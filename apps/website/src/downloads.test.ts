import { describe, expect, it, vi } from "vitest";

import {
  type DesktopRelease,
  detectDevice,
  parseDesktopRelease,
  readLatestRelease,
  recommendedInstaller,
} from "./downloads";

const tag = "@diffest/desktop@v1.4.2";

function releaseWith(...installers: string[]): DesktopRelease | null {
  return parseDesktopRelease({
    tag_name: tag,
    assets  : installers.map(key => ({ name: `Diffest-Desktop-1.4.2-${ key }` })),
  });
}

describe("latest desktop release", () => {
  it("distinguishes an unpublished release from a failed release check", async () => {
    const missing = await readLatestRelease(new Response(null, { status: 404 }));
    const failed = await readLatestRelease(new Response(null, { status: 503 }));
    const empty = await readLatestRelease(Response.json({
      tag_name: tag,
      assets  : [],
    }));

    expect(missing.kind).toBe("unpublished");
    expect(failed.kind).toBe("unavailable");
    expect(empty.kind).toBe("no-installers");
  });

  it("lists only installable assets from the release, including alternate formats", () => {
    const release = releaseWith(
      "macos-universal.dmg",
      "macos-arm64.app.tar.gz",
      "macos-arm64.dmg",
      "windows-x64.exe",
      "windows-arm64.msi",
      "linux-x64.AppImage",
      "linux-arm64.deb",
      "linux-arm64.rpm",
      "linux-arm64.rpm.sig",
    );

    expect(release?.version).toBe("1.4.2");
    expect(Object.keys(release?.installers ?? {})).toEqual([
      "macos-arm64.dmg",
      "macos-universal.dmg",
      "windows-x64.exe",
      "windows-arm64.msi",
      "linux-x64.AppImage",
      "linux-arm64.deb",
      "linux-arm64.rpm",
    ]);
    expect(release?.installers["macos-universal.dmg"]).toBe("https://github.com/ardalanaminidotcom/diffest/releases/download/%40diffest%2Fdesktop%40v1.4.2/Diffest-Desktop-1.4.2-macos-universal.dmg");
  });

  it("ignores other releases, malformed assets, and releases without installers", () => {
    expect(parseDesktopRelease(null)).toBeNull();

    const invalidReleases = [
      {
        tag_name: "v1.4.2",
        assets  : [],
      },
      {
        tag_name: tag,
        assets  : null,
      },
      {
        tag_name: tag,
        assets  : [null, { name: 42 }],
      },
    ];
    for (const release of invalidReleases) expect(parseDesktopRelease(release)).toBeNull();

    expect(releaseWith("linux-x64.AppImage.sig")).toBeNull();
  });
});

describe("desktop recommendations", () => {
  it.each([
    ["Macintosh; Intel Mac OS X 10_15_7", "macos", "universal"],
    ["Windows NT 10.0; Win64; x64", "windows", "x64"],
    ["X11; Linux x86_64", "linux", "x64"],
    ["X11; Linux aarch64", "linux", "arm64"],
  ])("selects a compatible target for %s", async (userAgent, platform, architecture) => {
    const device = await detectDevice({
      userAgent,
      maxTouchPoints: 0,
    });
    expect(device).toEqual({
      platform,
      architecture,
    });
  });

  it.each([
    ["Android 15; Linux", 5],
    ["X11; CrOS x86_64", 0],
    ["iPhone; CPU iPhone OS", 5],
    ["Macintosh; Intel Mac OS X 10_15_7", 5],
    ["FreeBSD", 0],
  ])("does not recommend an installer for %s", async (userAgent, maxTouchPoints) => {
    const device = await detectDevice({
      userAgent,
      maxTouchPoints,
    });
    expect(device).toBeNull();
  });

  it.each([
    ["Apple GPU", ["WEBGL_compressed_texture_astc"], "arm64"],
    ["Apple GPU", ["WEBGL_compressed_texture_pvrtc"], "arm64"],
    ["ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)", [], "arm64"],
    ["Apple GPU", [], "universal"],
    ["Intel Iris Plus Graphics", [], "universal"],
  ])("selects the matching macOS DMG for %s with extensions %j", async (renderer, extensions, architecture) => {
    const debug = { UNMASKED_RENDERER_WEBGL: 37_446 };
    const context = {
      getSupportedExtensions: () => extensions,
      getExtension(name: string): typeof debug | null {
        return name === "WEBGL_debug_renderer_info" ? debug : null;
      },
      getParameter: () => renderer,
    };
    const canvas = { getContext: () => context };
    vi.stubGlobal("document", { createElement: () => canvas });

    try {
      const device = await detectDevice({
        userAgent     : "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        maxTouchPoints: 0,
      });
      expect(device?.architecture).toBe(architecture);

      const release = releaseWith("macos-universal.dmg", "macos-arm64.dmg");
      const installer = device && recommendedInstaller(release, device);
      expect(installer?.href).toMatch(`macos-${ architecture }.dmg`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses the Apple Silicon hint without a separate bitness value on macOS", async () => {
    const device = await detectDevice({
      userAgent     : "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      maxTouchPoints: 0,
      userAgentData : { getHighEntropyValues: async () => ({ architecture: "arm" }) },
    });

    expect(device?.architecture).toBe("arm64");
  });

  it("uses available ARM hints and handles browsers that reject them", async () => {
    const windows = {
      userAgent     : "Windows NT 10.0; Win64; x64",
      maxTouchPoints: 0,
    };
    const armDevice = await detectDevice({
      ...windows,
      userAgentData: {
        getHighEntropyValues: async () => ({
          architecture: "arm",
          bitness     : "64",
        }),
      },
    });
    expect(armDevice?.architecture).toBe("arm64");

    const fallback = await detectDevice({
      ...windows,
      userAgentData: {
        getHighEntropyValues: async () => {
          throw new Error("Client hints disabled");
        },
      },
    });
    expect(fallback?.architecture).toBe("x64");
  });

  it("recommends a package before a release is published", () => {
    const installer = recommendedInstaller(null, {
      platform    : "linux",
      architecture: "arm64",
    });
    expect(installer).toEqual({
      platform    : "Linux",
      architecture: "ARM64",
      format      : "AppImage",
      href        : null,
    });
  });

  it("prefers the portable installer and stays on an architecture the device can run", () => {
    const release = releaseWith("macos-universal.dmg", "windows-arm64.msi", "linux-x64.AppImage", "linux-x64.deb");
    if (!release) throw new Error("Expected matching installers");

    const linux = recommendedInstaller(release, {
      platform    : "linux",
      architecture: "x64",
    });
    const macos = recommendedInstaller(release, {
      platform    : "macos",
      architecture: "arm64",
    });
    const windowsArm = recommendedInstaller(release, {
      platform    : "windows",
      architecture: "arm64",
    });
    const windowsX64 = recommendedInstaller(release, {
      platform    : "windows",
      architecture: "x64",
    });
    expect(linux?.href).toMatch(/\.AppImage$/);
    expect(macos?.href).toMatch(/universal\.dmg$/);
    expect(windowsArm?.href).toMatch(/arm64\.msi$/);
    expect(windowsX64).toBeNull();
  });
});
