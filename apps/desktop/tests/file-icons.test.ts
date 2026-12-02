import javascript from "@iconify-icons/devicon-plain/javascript";
import python from "@iconify-icons/devicon-plain/python";
import rust from "@iconify-icons/devicon-plain/rust";
import svelte from "@iconify-icons/devicon-plain/svelte";
import file from "@iconify-icons/lucide/file";
import { expect, it } from "vitest";
import { fileIcon } from "../src/lib/file-icons.js";

it("uses language icons for known filenames and a file icon for unknown types", () => {
  expect(fileIcon("lib.rs")).toBe(rust);
  expect(fileIcon("MAIN.RS")).toBe(rust);
  expect(fileIcon("settings.py")).toBe(python);
  expect(fileIcon("config.mjs")).toBe(javascript);
  expect(fileIcon("sidebar.svelte")).toBe(svelte);
  expect(fileIcon("unknown.bin")).toBe(file);
});
