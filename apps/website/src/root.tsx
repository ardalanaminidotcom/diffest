import { component$ } from "@builder.io/qwik";
import { QwikCityProvider, RouterOutlet } from "@builder.io/qwik-city";

import favicon from "../../desktop/static/favicon.png";
import "./site.css";

export default component$(() => {
  const title = "Diffest Git diff viewer";
  const description = "Compare local or remote Git branches in Diffest. Review commits and mark files as viewed.";

  return (
    <QwikCityProvider>
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="page-type" content="software" />
        <meta name="site-kind" content="software" />
        <meta name="theme-color" content="#101522" />
        <title>{title}</title>
        <meta name="description" content={description} />
        <meta property="og:title" content={title} />
        <meta property="og:description" content={description} />
        <meta property="og:type" content="website" />
        <link rel="icon" type="image/png" href={favicon} />
      </head>

      <body>
        <RouterOutlet />
      </body>
    </QwikCityProvider>
  );
});
