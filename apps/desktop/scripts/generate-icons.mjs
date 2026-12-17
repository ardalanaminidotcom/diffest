import { Buffer } from "node:buffer";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "@tauri-apps/cli";

// Some 1Password prompts enlarge the first image. Order Tauri's types by pixel
// size, keeping each legacy RGB entry next to its alpha mask (l8mk or s8mk).
const iconOrder = ["ic10", "ic09", "ic14", "ic08", "ic13", "ic07", "ic12", "ic11", "il32", "l8mk", "is32", "s8mk"];

function largestFirst(icon) {
  const header = icon.subarray(0, 8);
  const valid = header.toString("ascii", 0, 4) === "icns" && header.readUInt32BE(4) === icon.length;
  if (!valid) throw new Error("Invalid ICNS header.");

  const entries = new Map();
  for (let offset = 8; offset < icon.length;) {
    const type = icon.toString("ascii", offset, offset + 4);
    const length = icon.readUInt32BE(offset + 4);
    if (length <= 8 || offset + length > icon.length) throw new Error(`Invalid ICNS length for ${ type }.`);
    if (!iconOrder.includes(type) || entries.has(type)) throw new Error(`Unexpected ICNS entry ${ type }.`);

    entries.set(type, icon.subarray(offset, offset + length));
    offset += length;
  }

  if (entries.size !== iconOrder.length) throw new Error("Missing ICNS entries.");
  return Buffer.concat([header, ...iconOrder.map(type => entries.get(type))]);
}

const desktop = "apps/desktop";
const icons = new Map();
const output = mkdtempDisposableSync(join(tmpdir(), "diffest-icons-"));
try {
  await run(["icon", join(desktop, "app-icon.svg"), "--output", output.path]);

  // Require the full desktop set before replacing any tracked assets.
  const names = [
    "icon.icns",
    "icon.ico",
    "icon.png",
    "32x32.png",
    "128x128.png",
    "128x128@2x.png",
    "StoreLogo.png",
    "Square30x30Logo.png",
    "Square44x44Logo.png",
    "Square71x71Logo.png",
    "Square89x89Logo.png",
    "Square107x107Logo.png",
    "Square142x142Logo.png",
    "Square150x150Logo.png",
    "Square284x284Logo.png",
    "Square310x310Logo.png",
  ];
  for (const name of names) {
    const data = readFileSync(join(output.path, name));
    if (data.length === 0) throw new Error(`Empty desktop icon ${ name }.`);
    icons.set(name, name === "icon.icns" ? largestFirst(data) : data);
  }
} finally {
  output.remove();
}

for (const [name, data] of icons) writeFileSync(join(desktop, "src-tauri/icons", name), data);
writeFileSync(join(desktop, "static/favicon.png"), icons.get("128x128.png"));
