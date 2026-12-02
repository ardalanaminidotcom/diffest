import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const [version, directory, repository, tag] = process.argv.slice(2);

// Use the tag that will be public when the draft is published.
const downloadBase = `${ repository }/releases/download/${ encodeURIComponent(tag) }`;
const packages = {
  "darwin-aarch64"        : "macos-arm64.app.tar.gz",
  "darwin-universal"      : "macos-universal.app.tar.gz",
  "darwin-x86_64"         : "macos-x64.app.tar.gz",
  "linux-aarch64-appimage": "linux-arm64.AppImage",
  "linux-x86_64-appimage" : "linux-x64.AppImage",
  "windows-aarch64-msi"   : "windows-arm64.msi",
  "windows-aarch64-nsis"  : "windows-arm64.exe",
  "windows-x86_64-msi"    : "windows-x64.msi",
  "windows-x86_64-nsis"   : "windows-x64.exe",
};
const platforms = Object.fromEntries(Object.entries(packages).map(([target, suffix]) => {
  const name = `Diffest-Desktop-${ version }-${ suffix }`;
  const signature = readFileSync(join(directory, `${ name }.sig`), "utf8").trim();
  if (!signature) throw new Error(`Empty update signature: ${ name }`);
  const entry = {
    signature,
    url: `${ downloadBase }/${ name }`,
  };
  return [target, entry];
}));

const manifest = {
  version,
  platforms,
};
process.stdout.write(`${ JSON.stringify(manifest, null, 2) }\n`);
