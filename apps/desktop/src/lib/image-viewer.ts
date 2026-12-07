import type { FileDetails } from "./file-details.js";
import type { DiffLayout } from "./revisions.js";
import type { Theme } from "./theme.js";

type ImageLayout = "focus" | "side-by-side" | "swipe";
type ImageSide = "before" | "after";
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface ImageViewerOptions {
  layout: ImageLayout;
  side: ImageSide;
  reveal: number;
  theme: Theme;
}

interface ImageViewerData {
  details: FileDetails;
  options: ImageViewerOptions;
}

/* eslint-enable @stylistic/key-spacing */

const defaultImageReveal = 50;
const imageSides = ["before", "after"] as const;
const imageSideLabels = {
  before: "Before",
  after : "After",
};
const imageLayoutChoices = [
  {
    choices: [
      {
        value: "focus",
        label: "Focus",
      },
      {
        value: "side-by-side",
        label: "Side by side",
      },
      {
        value: "swipe",
        label: "Swipe",
      },
    ],
  },
];

function defaultImageLayout(layout: DiffLayout): ImageLayout {
  return layout === "split" ? "side-by-side" : "swipe";
}

function hasImagePair(details: FileDetails): boolean {
  return !!details.before?.preview && !!details.after?.preview;
}

function availableImageSide(details: FileDetails | null, side: ImageSide = "after"): ImageSide {
  const other = side === "after" ? "before" : "after";
  return !details?.[side]?.preview && details?.[other]?.preview ? other : side;
}

export {
  availableImageSide,
  defaultImageLayout,
  defaultImageReveal,
  hasImagePair,
  imageLayoutChoices,
  imageSideLabels,
  imageSides,
};
export type { ImageLayout, ImageSide, ImageViewerData, ImageViewerOptions };
