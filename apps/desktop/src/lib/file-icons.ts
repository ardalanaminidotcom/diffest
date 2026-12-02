import bash from "@iconify-icons/devicon-plain/bash";
import c from "@iconify-icons/devicon-plain/c";
import cplusplus from "@iconify-icons/devicon-plain/cplusplus";
import css3 from "@iconify-icons/devicon-plain/css3";
import go from "@iconify-icons/devicon-plain/go";
import html5 from "@iconify-icons/devicon-plain/html5";
import java from "@iconify-icons/devicon-plain/java";
import javascript from "@iconify-icons/devicon-plain/javascript";
import json from "@iconify-icons/devicon-plain/json";
import python from "@iconify-icons/devicon-plain/python";
import ruby from "@iconify-icons/devicon-plain/ruby";
import rust from "@iconify-icons/devicon-plain/rust";
import svelte from "@iconify-icons/devicon-plain/svelte";
import swift from "@iconify-icons/devicon-plain/swift";
import toml from "@iconify-icons/devicon-plain/toml";
import vuejs from "@iconify-icons/devicon-plain/vuejs";
import yaml from "@iconify-icons/devicon-plain/yaml";
import file from "@iconify-icons/lucide/file";
import fileArchive from "@iconify-icons/lucide/file-archive";
import fileImage from "@iconify-icons/lucide/file-image";
import fileText from "@iconify-icons/lucide/file-text";

const typescript = {
  body: '<rect x="2" y="2" width="20" height="20" rx="2" fill="currentColor"/>'
    + '<path d="M5.5 10.5h7m-3.5 0v8m10-7.3c-.8-1.2-4.2-1.4-4.2 1 0 2.6 4.6 1.4 4.6 4 0 2.8-3.9 2.4-5 1.4"'
    + ' fill="none" stroke="var(--ui-canvas)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  width : 24,
  height: 24,
};

const markdown = {
  body: '<rect x="2" y="5" width="20" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="2"/>'
    + '<path d="M5.5 15v-6l3 3 3-3v6m5.5-6v6m-2-2 2 2 2-2"'
    + ' fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  width : 24,
  height: 24,
};

const iconGroups = [
  [typescript, "ts tsx mts cts"],
  [markdown, "md markdown mdx"],
  [javascript, "js jsx mjs cjs"],
  [rust, "rs"],
  [python, "py pyi"],
  [ruby, "rb"],
  [go, "go"],
  [java, "java"],
  [swift, "swift"],
  [c, "c h"],
  [cplusplus, "cpp cc cxx hpp hxx"],
  [bash, "sh bash"],
  [svelte, "svelte"],
  [vuejs, "vue"],
  [html5, "html htm"],
  [css3, "css scss"],
  [json, "json jsonc"],
  [yaml, "yaml yml"],
  [toml, "toml"],
  [fileText, "txt log"],
  [fileImage, "svg png jpg jpeg gif webp ico avif"],
  [fileArchive, "zip gz tar xz"],
] as const;
const icons = new Map<string, typeof file>();
for (const [icon, extensions] of iconGroups) {
  const suffixes = extensions.split(" ");
  for (const suffix of suffixes) icons.set(suffix, icon);
}

function fileIcon(name: string): typeof file {
  const suffix = name.lastIndexOf(".");
  return suffix === -1 ? file : icons.get(name.slice(suffix + 1).toLowerCase()) ?? file;
}

export { fileIcon, typescript };
