import { type RenderToStreamOptions, type RenderToStreamResult, renderToStream } from "@builder.io/qwik/server";
import { manifest } from "@qwik-client-manifest";

import Root from "./root";

export default async function render(options: RenderToStreamOptions): Promise<RenderToStreamResult> {
  return renderToStream(<Root />, {
    manifest,
    ...options,
    containerAttributes: {
      "lang"     : "en",
      "data-type": "software",
    },
  });
}
