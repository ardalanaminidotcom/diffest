import { component$ } from "@builder.io/qwik";
import { QwikCityProvider, RouterOutlet } from "@builder.io/qwik-city";

import favicon from "../../desktop/static/favicon.png";
import "./site.css";

export default component$(() => {
  const title = "Diffest · Git diff viewer for local changes and GitHub pull requests";
  const description = "Compare branches, inspect commits and review GitHub pull requests on macOS, Windows and Linux.";

  return (
    <QwikCityProvider>
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="page-type" content="software" />
        <meta name="site-kind" content="software" />
        <meta name="theme-color" content="#0f172a" />
        <title>{title}</title>
        <meta name="description" content={description} />
        <meta property="og:title" content={title} />
        <meta property="og:description" content={description} />
        <meta property="og:type" content="website" />
        <link rel="icon" type="image/png" href={favicon} />
      </head>

      <body
        class={[
          "scheme-dark bg-slate-900 font-sans text-slate-100 selection:bg-emerald-300 selection:text-slate-950",
          "**:focus-visible:outline-2 **:focus-visible:outline-offset-4 **:focus-visible:outline-emerald-300",
        ]}
      >
        <RouterOutlet />
      </body>
    </QwikCityProvider>
  );
});
