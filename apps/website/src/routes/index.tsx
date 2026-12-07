import { component$, useSignal, useVisibleTask$ } from "@builder.io/qwik";

import reviewImage from "../../../../docs/diffest-review.png";
import logo from "../../../desktop/static/favicon.png";
import {
  type DesktopRelease,
  type Device,
  type Platform,
  type ReleaseState,
  detectDevice,
  installerKey,
  latestReleaseApi,
  latestReleaseUrl,
  platforms,
  projectUrl,
  readLatestRelease,
  recommendedInstaller,
  releasesUrl,
} from "../downloads";

const releaseTimeout = 5000;
const releaseMessages = {
  "loading"      : "Checking GitHub for installers.",
  "unpublished"  : "There are no desktop releases yet.",
  "unavailable"  : "The installer list did not load. Refresh this page to try again.",
  "no-installers": "The latest release has no desktop installers.",
  "ready"        : "Choose an installer for your operating system.",
};

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface InstallerProperties {
  platform: Platform;
  release: DesktopRelease | null;
}
/* eslint-enable @stylistic/key-spacing */

const DownloadIcon = component$(() => {
  const size = 19;

  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none">
      <path
        d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
});

const Installers = component$(({ platform, release }: InstallerProperties) => {
  const groups = platform.groups.map(group => ({
    label  : group.label,
    options: group.formats.map(format => ({
      format,
      href: release?.installers[installerKey(platform.id, group.id, format)],
    })),
  }));
  const available = release ? groups.filter(group => group.options.some(option => option.href)) : groups;

  return (
    <article class="platform">
      <h3>{platform.name}</h3>

      {available.map((group) => {
        const links = group.options.map(({ format, href }) => {
          const label = format === "AppImage" ? format : `.${ format }`;
          if (!href) return release ? null : <span key={format}>{label}</span>;

          return (
            <a
              key={format}
              href={href}
              aria-label={`Download Diffest for ${ platform.name }, ${ group.label } ${ label }`}
            >
              {label}
            </a>
          );
        });

        return (
          <div class="installer-group" key={group.label}>
            <span>{group.label}</span>
            <div class="installer-links">{links}</div>
          </div>
        );
      })}

      {available.length === 0 && <p class="platform-empty">This release has no installer for {platform.name}.</p>}
    </article>
  );
});

export default component$(() => {
  const device = useSignal<Device | null>(null);
  const state = useSignal<ReleaseState>({ kind: "loading" });

  useVisibleTask$(async () => {
    const request = fetch(latestReleaseApi, { signal: AbortSignal.timeout(releaseTimeout) })
      .then(readLatestRelease)
      .catch(() => ({ kind: "unavailable" } as const));

    device.value = await detectDevice(navigator);
    state.value = await request;
  }, { strategy: "document-ready" });

  const release = state.value.kind === "ready" ? state.value.release : null;
  const recommended = device.value ? recommendedInstaller(release, device.value) : null;
  const buttonHref = recommended?.href ?? (release ? "#downloads" : null);
  const buttonLabel = recommended
    ? `Download for ${ recommended.platform }`
    : release ? "Choose an installer" : "Download Diffest";
  const releaseMessage = release && recommended?.href
    ? `Version ${ release.version }`
    : releaseMessages[state.value.kind];

  const match = recommended
    ? `We recommend the ${ recommended.architecture } .${ recommended.format } file for this computer.`
    : null;
  const DownloadControl = buttonHref ? "a" : "button";
  const downloadAttributes = buttonHref
    ? { href: buttonHref }
    : {
        type    : "button" as const,
        disabled: true,
      };

  return (
    <>
      <a class="skip-link" href="#main">Skip to content</a>

      <header class="container site-header">
        <a class="brand" href={import.meta.env.BASE_URL}>
          <img src={logo} alt="" width="36" height="36" />
          Diffest
        </a>

        <nav aria-label="Main navigation">
          <a href="#features">Features</a>
          <a href="#downloads">Downloads</a>
          <a href={projectUrl}>GitHub</a>
        </nav>
      </header>

      <main id="main">
        <section class="hero container" aria-labelledby="intro">
          <div class="hero-copy">
            <h1 id="intro">
              Review
              {" "}
              <span>Git changes</span>
            </h1>

            <p>Diffest is a Git diff viewer for macOS, Windows, and Linux.</p>

            <div class="hero-download">
              <div class="hero-actions">
                <DownloadControl
                  class="button"
                  {...downloadAttributes}
                  aria-describedby="download-status"
                >
                  <DownloadIcon />
                  {buttonLabel}
                </DownloadControl>

                {buttonHref !== "#downloads" && <a class="other-downloads" href="#downloads">All installers</a>}
              </div>

              <p class="download-status" id="download-status" role="status">
                {match && <span class="download-match">{match}</span>}
                <span>{releaseMessage}</span>
              </p>
            </div>
          </div>

          <div class="product-frame">
            <img
              src={reviewImage}
              alt="A Git diff in Diffest with two of four files marked as viewed."
              width="1280"
              height="680"
              fetchPriority="high"
            />
          </div>
        </section>

        <section class="features-section" id="features" aria-labelledby="features-title">
          <div class="container">
            <h2 id="features-title">Git review features</h2>

            <ul class="feature-list">
              <li>
                <h3>Branches and commits</h3>
                <p>Compare local or remote branches. Open a commit or view staged and unstaged changes.</p>
              </li>

              <li>
                <h3>File groups and diff views</h3>
                <p>Group files by path. View each diff in one column or side by side.</p>
              </li>

              <li>
                <h3>Viewed files</h3>
                <p>Mark files or groups as viewed. Diffest saves those marks on your computer.</p>
              </li>
            </ul>
          </div>
        </section>

        <section class="download-section" id="downloads" aria-labelledby="download-title">
          <div class="container download-layout">
            <div class="download-heading">
              <h2 id="download-title">Download Diffest</h2>
              <p>{release ? `Version ${ release.version }. Diffest needs Git to open a repository.` : releaseMessage}</p>
              {state.value.kind === "unavailable" && <a href={releasesUrl}>View releases on GitHub</a>}
              {release && <a href={latestReleaseUrl}>Release notes</a>}

              <noscript>
                <a href={releasesUrl}>Find installers on GitHub</a>
              </noscript>
            </div>

            <div class="platforms">
              {platforms.map(platform => <Installers key={platform.id} platform={platform} release={release} />)}
            </div>
          </div>
        </section>
      </main>

      <footer class="container site-footer">
        <a class="brand" href={import.meta.env.BASE_URL}>
          <img src={logo} alt="" width="30" height="30" />
          Diffest
        </a>

        <nav aria-label="Project links">
          <a href={projectUrl}>Source code</a>
          <a href={`${ projectUrl }/issues`}>Report an issue</a>
          <a href={`${ projectUrl }/blob/main/LICENSE`}>Apache 2.0 license</a>
        </nav>
      </footer>
    </>
  );
});
