import type { IconifyIcon } from "@iconify/svelte/dist/OfflineIcon.svelte";

const colors = {
  Slate : "#59657a",
  Red   : "#d04b54",
  Orange: "#d76c30",
  Amber : "#ba830f",
  Green : "#249362",
  Teal  : "#138987",
  Sky   : "#2085bd",
  Blue  : "#386fda",
  Indigo: "#5b60cf",
  Violet: "#8554ce",
  Pink  : "#ca4e96",
  Rose  : "#c54a71",
};

type IconColor = keyof typeof colors;
const colorNames = Object.keys(colors).filter((name): name is IconColor => Object.hasOwn(colors, name));

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface IconFile {
  path: string;
  external: boolean;
  src: string;
}

interface LucideIcon {
  kind: "lucide";
  name: string;
  color: IconColor;
}

interface LettersIcon {
  kind: "letters";
  text: string;
  color: IconColor;
}

interface EmojiIcon {
  kind: "emoji";
  emoji: string;
}

interface FileIcon {
  kind: "file";
  path: string;
}

interface ImageIcon {
  kind: "image";
  name: string;
  src: string;
}

type CustomIcon = LucideIcon | LettersIcon | EmojiIcon;
type Choice = FileIcon | ImageIcon | CustomIcon | null;

interface ProjectIcons {
  files: IconFile[];
  selected: IconFile | null;
  choice: Choice;
}
/* eslint-enable @stylistic/key-spacing */

type Catalog = Record<string, IconifyIcon>;

async function loadCatalog(): Promise<Catalog> {
  const { icons } = await import("@iconify-json/lucide");
  return icons.icons;
}

function validIcon(choice: Choice): boolean {
  if (choice?.kind === "letters") return /^[\p{L}\p{N}]{1,2}$/u.test(choice.text);
  if (choice?.kind === "emoji") {
    return /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u.test(choice.emoji)
      && [...new Intl.Segmenter().segment(choice.emoji)].length === 1;
  }
  return true;
}

export {
  type Catalog,
  type Choice,
  type CustomIcon,
  type IconFile,
  type ProjectIcons,
  colorNames,
  colors,
  loadCatalog,
  validIcon,
};
