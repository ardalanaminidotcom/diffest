const repository = "ardalanaminidotcom/diffest";
const notFoundStatus = 404;

const projectUrl = `https://github.com/${ repository }`;
const releasesUrl = `${ projectUrl }/releases`;
const latestReleaseUrl = `${ releasesUrl }/latest`;
const latestReleaseApi = `https://api.github.com/repos/${ repository }/releases/latest`;

const platforms = [
  {
    id    : "macos",
    name  : "macOS",
    groups: [
      {
        id     : "arm64",
        label  : "Apple Silicon",
        formats: ["dmg"],
      },
      {
        id     : "universal",
        label  : "Universal",
        formats: ["dmg"],
      },
    ],
  },
  {
    id    : "windows",
    name  : "Windows",
    groups: [
      {
        id     : "x64",
        label  : "x64",
        formats: ["exe", "msi"],
      },
      {
        id     : "arm64",
        label  : "ARM64",
        formats: ["exe", "msi"],
      },
    ],
  },
  {
    id    : "linux",
    name  : "Linux",
    groups: [
      {
        id     : "x64",
        label  : "x64",
        formats: ["AppImage", "deb", "rpm"],
      },
      {
        id     : "arm64",
        label  : "ARM64",
        formats: ["AppImage", "deb", "rpm"],
      },
    ],
  },
] as const;

type Platform = (typeof platforms)[number];
type Architecture = Platform["groups"][number]["id"];
type Format = Platform["groups"][number]["formats"][number];

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Device {
  platform: Platform["id"];
  architecture: Architecture;
}

interface DesktopRelease {
  version: string;
  installers: Record<string, string>;
}

interface Installer {
  platform: Platform["name"];
  architecture: Platform["groups"][number]["label"];
  format: Format;
  href: string | null;
}

type ReleaseState
  = | { kind: "loading" | "unpublished" | "unavailable" | "no-installers"; }
    | {
      kind: "ready";
      release: DesktopRelease;
    };

interface BrowserInfo {
  userAgent: string;
  maxTouchPoints: number;
  userAgentData?: {
    getHighEntropyValues(hints: string[]): Promise<{
      architecture?: string;
      bitness?: string;
    }>;
  };
}

/* eslint-enable @stylistic/key-spacing */

function installerKey(platform: Platform["id"], architecture: Architecture, format: Format): string {
  return `${ platform }-${ architecture }.${ format }`;
}

function parseDesktopRelease(data: unknown): DesktopRelease | null {
  if (typeof data !== "object" || !data || !("tag_name" in data) || !("assets" in data)) return null;

  const { tag_name: tag, assets } = data;
  if (typeof tag !== "string" || !/^@diffest\/desktop@v\d+\.\d+\.\d+$/.test(tag) || !Array.isArray(assets)) return null;

  const version = tag.slice("@diffest/desktop@v".length);
  const names = new Set<unknown>();
  for (const asset of assets as unknown[]) {
    if (typeof asset !== "object" || !asset || !("name" in asset)) continue;

    names.add(asset.name);
  }

  const downloadBase = `${ projectUrl }/releases/download/${ encodeURIComponent(tag) }`;
  const installers: Record<string, string> = {};
  for (const platform of platforms) {
    for (const group of platform.groups) {
      for (const format of group.formats) {
        const key = installerKey(platform.id, group.id, format);
        const name = `Diffest-Desktop-${ version }-${ key }`;
        if (names.has(name)) installers[key] = `${ downloadBase }/${ name }`;
      }
    }
  }

  return Object.keys(installers).length > 0
    ? {
        version,
        installers,
      }
    : null;
}

function hasAppleSiliconGraphics(): boolean {
  if (typeof document === "undefined") return false;

  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl", { failIfMajorPerformanceCaveat: true });
    if (!gl) return false;

    try {
      // Apple-family GPUs expose these formats on macOS. A generic "Apple GPU" name alone is ambiguous.
      const extensions = gl.getSupportedExtensions();
      if (extensions?.includes("WEBGL_compressed_texture_astc")
        || extensions?.includes("WEBGL_compressed_texture_pvrtc")) return true;

      const debug = gl.getExtension("WEBGL_debug_renderer_info");
      const renderer: unknown = debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL);
      return typeof renderer === "string" && /\bApple [AM]\d+\b/i.test(renderer);
    } finally {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch {
    return false;
  }
}

async function detectDevice(browser: BrowserInfo): Promise<Device | null> {
  const { userAgent, maxTouchPoints, userAgentData } = browser;
  if (/Android|CrOS|iPhone|iPad|iPod|Windows Phone/i.test(userAgent)) return null;

  let platform: Device["platform"];
  if (/Windows/i.test(userAgent)) platform = "windows";
  else if (/Macintosh|Mac OS X/i.test(userAgent) && maxTouchPoints < 2) platform = "macos";
  else if (/Linux/i.test(userAgent)) platform = "linux";
  else return null;

  // Safari and Firefox omit architecture hints, and Apple Silicon browsers can report an Intel Mac.
  const hints = await userAgentData?.getHighEntropyValues(["architecture", "bitness"]).catch(() => null);
  const armHint = hints?.architecture === "arm" && (hints.bitness === "64" || platform === "macos");
  const reportedArm = armHint || /\b(?:arm64|aarch64)\b/i.test(userAgent);
  const appleSilicon = !reportedArm && platform === "macos" && hasAppleSiliconGraphics();
  const architecture = reportedArm || appleSilicon ? "arm64" : platform === "macos" ? "universal" : "x64";
  return {
    platform,
    architecture,
  };
}

async function readLatestRelease(response: Response): Promise<ReleaseState> {
  if (response.status === notFoundStatus) return { kind: "unpublished" };
  if (!response.ok) return { kind: "unavailable" };

  const release = parseDesktopRelease(await response.json());
  return release
    ? {
        kind: "ready",
        release,
      }
    : { kind: "no-installers" };
}

function recommendedInstaller(release: DesktopRelease | null, device: Device): Installer | null {
  const platform = platforms.find(candidate => candidate.id === device.platform);
  if (!platform) return null;

  const preferred = platform.groups.find(group => group.id === device.architecture);
  const universal = platform.groups.find(group => group.id === "universal");
  for (const group of [preferred, universal]) {
    if (!group) continue;

    for (const format of group.formats) {
      const href = release?.installers[installerKey(device.platform, group.id, format)] ?? null;
      if (!release || href) {
        return {
          platform    : platform.name,
          architecture: group.label,
          format,
          href,
        };
      }
    }
  }

  return null;
}

export type { DesktopRelease, Device, Platform, ReleaseState };
export {
  detectDevice,
  installerKey,
  latestReleaseApi,
  latestReleaseUrl,
  parseDesktopRelease,
  platforms,
  projectUrl,
  readLatestRelease,
  recommendedInstaller,
  releasesUrl,
};
