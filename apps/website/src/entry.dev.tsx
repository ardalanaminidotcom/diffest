// oxlint-disable js-plugin-unicorn/name-replacements -- Qwik discovers this development entry by filename.
import { type RenderResult, render } from "@builder.io/qwik";

import Root from "./root";

export default async function main(): Promise<RenderResult> {
  return render(document, <Root />);
}
