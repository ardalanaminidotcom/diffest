import { component$, useSignal, useVisibleTask$ } from "@builder.io/qwik";

import darkReviewImage from "../../../../docs/diffest-review-dark.png";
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

const pageWidth = "mx-auto max-w-7xl px-4 sm:px-6 lg:px-8";
const siteBar = "flex flex-wrap items-center justify-between gap-x-3 sm:gap-x-6";
const brand = "inline-flex min-h-11 items-center gap-2 text-lg font-bold tracking-tight sm:text-xl";
const navigation = "flex flex-wrap gap-x-3 text-sm font-medium text-slate-300 sm:gap-x-8";
const navLink = "inline-flex min-h-11 items-center hover:text-white hover:underline";
const sectionSpacing = "border-t border-slate-700 py-16 lg:py-24";
const sectionHeading = "text-4xl font-bold tracking-tight text-balance sm:text-5xl lg:text-6xl";
const featureItem = "border-t border-emerald-800 pt-5";
const featureHeading = "text-xl font-semibold tracking-tight";
const detail = "mt-2 text-base leading-relaxed text-slate-300 sm:text-lg";
const releaseLink = "inline-flex min-h-11 items-center text-emerald-300 underline underline-offset-4";
const installerListLink = "inline-flex min-h-11 items-center font-semibold underline underline-offset-4";
const productFrame = [
  "max-w-3xl rounded-xl border border-slate-600 bg-slate-800 p-1 shadow-2xl shadow-black/40",
  "sm:p-2 lg:col-span-3",
  "motion-safe:transition-opacity motion-safe:duration-500 motion-safe:starting:opacity-60",
];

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
    <article class="grid grid-cols-3 gap-x-3 gap-y-1 border-b border-slate-700 py-4">
      <h3 class="row-span-2 text-lg font-semibold tracking-tight">{platform.name}</h3>

      {available.map((group) => {
        const links = group.options.map(({ format, href }) => {
          const label = format === "AppImage" ? format : `.${ format }`;
          if (!href) return release ? null : <span key={format}>{label}</span>;

          return (
            <a
              key={format}
              class="inline-flex min-h-11 items-center px-1 text-emerald-300 hover:underline"
              href={href}
              aria-label={`Download Diffest for ${ platform.name }, ${ group.label } ${ label }`}
            >
              {label}
            </a>
          );
        });

        return (
          <div class="col-span-2 flex min-h-8 flex-wrap items-center gap-x-3" key={group.label}>
            <span class="min-w-20">{group.label}</span>
            <div class="flex flex-wrap items-center gap-x-2 text-sm text-slate-300">{links}</div>
          </div>
        );
      })}

      {available.length === 0
        && <p class="col-span-2 text-slate-300">This release has no installer for {platform.name}.</p>}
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
      <a
        class="fixed -top-4 left-3 z-10 -translate-y-full rounded-md bg-emerald-300 px-4 py-3 text-slate-950
          focus:top-3 focus:translate-y-0"
        href="#main"
      >
        Skip to content
      </a>

      <header class={[pageWidth, siteBar, "min-h-16 border-b border-slate-700 sm:min-h-20"]}>
        <a class={brand} href={import.meta.env.BASE_URL}>
          <img src={logo} alt="" width="36" height="36" />
          Diffest
        </a>

        <nav class={navigation} aria-label="Main navigation">
          <a class={navLink} href="#features">Features</a>
          <a class={navLink} href="#downloads">Downloads</a>
          <a class={navLink} href={projectUrl}>GitHub</a>
        </nav>
      </header>

      <main id="main">
        <section
          class={[
            pageWidth,
            "grid items-center gap-8 py-12 sm:gap-12 sm:py-16",
            "lg:min-h-172 lg:grid-cols-5 lg:gap-16 lg:py-24",
          ]}
          aria-labelledby="intro"
        >
          <div class="lg:col-span-2">
            <h1 class="text-5xl leading-none font-bold tracking-tight sm:text-6xl xl:text-7xl" id="intro">
              Review
              {" "}
              <span class="block text-emerald-300">Git changes</span>
            </h1>

            <p class="mt-5 max-w-sm text-lg leading-relaxed text-pretty text-slate-300">
              Review local changes and GitHub pull requests in one desktop app for macOS, Windows, and Linux.
            </p>

            <div class="mt-8">
              <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
                <DownloadControl
                  class={[
                    "inline-flex min-h-12 items-center justify-center gap-2 rounded-lg border border-transparent",
                    "bg-emerald-300 px-4 py-2.5 font-semibold text-slate-950 not-disabled:hover:bg-emerald-200",
                    "disabled:cursor-not-allowed disabled:border-emerald-800 disabled:bg-emerald-950",
                    "disabled:text-emerald-100",
                    "motion-safe:transition motion-safe:not-disabled:hover:-translate-y-0.5",
                    "motion-safe:not-disabled:active:translate-y-px",
                  ]}
                  {...downloadAttributes}
                  aria-describedby="download-status"
                >
                  <DownloadIcon />
                  {buttonLabel}
                </DownloadControl>

                {buttonHref !== "#downloads" && <a class={installerListLink} href="#downloads">All installers</a>}
              </div>

              <p class="mt-3 grid min-h-12 gap-1 text-sm text-slate-300" id="download-status" role="status">
                {match && <span class="text-emerald-300">{match}</span>}
                <span>{releaseMessage}</span>
              </p>
            </div>
          </div>

          <div class={productFrame}>
            <picture>
              <source media="(prefers-color-scheme: dark)" srcset={darkReviewImage} />

              <img
                class="w-full rounded-lg"
                src={reviewImage}
                alt="Diffest showing a unified Worktree diff and three of eight files reviewed."
                width="2720"
                height="1688"
                fetchPriority="high"
              />
            </picture>
          </div>
        </section>

        <section class={[sectionSpacing, "bg-slate-800/50"]} id="features" aria-labelledby="features-title">
          <div class={pageWidth}>
            <h2 class={sectionHeading} id="features-title">Git review features</h2>

            <ul class="mt-8 grid gap-6 sm:grid-cols-3 lg:mt-12 lg:gap-12">
              <li class={featureItem}>
                <h3 class={featureHeading}>Local changes</h3>

                <p class={detail}>
                  Compare branches, inspect a commit or review staged and unstaged changes side by side.
                </p>
              </li>

              <li class={featureItem}>
                <h3 class={featureHeading}>GitHub pull requests</h3>

                <p class={detail}>
                  Paste a pull request URL to review without cloning. Connect GitHub to sync viewed marks.
                </p>
              </li>

              <li class={featureItem}>
                <h3 class={featureHeading}>Review progress</h3>
                <p class={detail}>Group files by path, check off a folder or filter the list to see what’s left.</p>
              </li>
            </ul>
          </div>
        </section>

        <section class={sectionSpacing} id="downloads" aria-labelledby="download-title">
          <div class={[pageWidth, "grid gap-8 lg:grid-cols-5 lg:gap-16"]}>
            <div class="lg:col-span-2">
              <h2 class={sectionHeading} id="download-title">Download Diffest</h2>

              <p class={detail}>
                {release ? `Version ${ release.version }. Local projects use your installed copy of Git.` : releaseMessage}
              </p>

              {state.value.kind === "unavailable"
                && <a class={releaseLink} href={releasesUrl}>View releases on GitHub</a>}

              {release && <a class={releaseLink} href={latestReleaseUrl}>Release notes</a>}

              <noscript>
                <a class={releaseLink} href={releasesUrl}>Find installers on GitHub</a>
              </noscript>
            </div>

            <div class="border-t border-slate-700 lg:col-span-3">
              {platforms.map(platform => <Installers key={platform.id} platform={platform} release={release} />)}
            </div>
          </div>
        </section>
      </main>

      <footer class={[pageWidth, siteBar, "min-h-22 border-t border-slate-700"]}>
        <a class={brand} href={import.meta.env.BASE_URL}>
          <img src={logo} alt="" width="30" height="30" />
          Diffest
        </a>

        <nav class={navigation} aria-label="Project links">
          <a class={navLink} href={projectUrl}>Source code</a>
          <a class={navLink} href={`${ projectUrl }/issues`}>Report an issue</a>
          <a class={navLink} href={`${ projectUrl }/blob/main/LICENSE`}>Apache 2.0 license</a>
        </nav>
      </footer>
    </>
  );
});
