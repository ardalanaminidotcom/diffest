import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";

const desktop = join(import.meta.dirname, "../apps/desktop");

function checkMacIcon(path) {
  const icon = readFileSync(path);
  assert.equal(icon.toString("ascii", 0, 4), "icns");
  assert.equal(icon.readUInt32BE(4), icon.length);

  const pngWidthOffset = 16;
  const pngHeightOffset = 20;
  const entries = [];
  for (let offset = 8; offset < icon.length;) {
    const type = icon.toString("ascii", offset, offset + 4);
    const length = icon.readUInt32BE(offset + 4);
    assert.ok(length > 8 && offset + length <= icon.length);
    const data = icon.subarray(offset + 8, offset + length);
    if (data.toString("ascii", 1, 4) === "PNG") {
      const width = data.readUInt32BE(pngWidthOffset);
      assert.equal(data.readUInt32BE(pngHeightOffset), width);
      entries.push(`${ type } ${ width }px`);
    } else {
      entries.push(type);
    }
    offset += length;
  }

  assert.deepEqual(entries, [
    "ic10 1024px",
    "ic09 512px",
    "ic14 512px",
    "ic08 256px",
    "ic13 256px",
    "ic07 128px",
    "ic12 64px",
    "ic11 32px",

    // Legacy 32px and 16px RGB images, each followed by its alpha mask.
    "il32",
    "l8mk",
    "is32",
    "s8mk",
  ], "Run pnpm icons:generate to restore the macOS icon order.");
}

test("the committed macOS icon keeps every resolution largest first for 1Password prompts", () => {
  checkMacIcon(join(desktop, "src-tauri/icons/icon.icns"));
});

test("icon generation refreshes the desktop set and shared favicon from the SVG", (t) => {
  const workspace = mkdtempDisposableSync(join(tmpdir(), "diffest-icons-test-"));
  t.after(() => workspace.remove());
  const app = join(workspace.path, "apps/desktop");
  const icons = join(app, "src-tauri/icons");
  mkdirSync(icons, { recursive: true });
  mkdirSync(join(app, "static"));
  copyFileSync(join(desktop, "app-icon.svg"), join(app, "app-icon.svg"));

  execFileSync(process.execPath, [join(desktop, "scripts/generate-icons.mjs")], {
    cwd  : workspace.path,
    stdio: "pipe",
  });

  const expected = readdirSync(join(desktop, "src-tauri/icons")).filter(name => !name.startsWith("."));
  assert.deepEqual(readdirSync(icons).toSorted(), expected.toSorted());
  checkMacIcon(join(icons, "icon.icns"));
  assert.deepEqual(readFileSync(join(app, "static/favicon.png")), readFileSync(join(icons, "128x128.png")));
});
