import angular from "@iconify-icons/devicon/angular";
import docker from "@iconify-icons/devicon/docker";
import javascript from "@iconify-icons/devicon/javascript";
import python from "@iconify-icons/devicon/python";
import rust from "@iconify-icons/devicon/rust";
import svelte from "@iconify-icons/devicon/svelte";
import typescript from "@iconify-icons/devicon/typescript";
import graphql from "@iconify-icons/logos/graphql";
import file from "@iconify-icons/lucide/file";
import fileDiff from "@iconify-icons/lucide/file-diff";
import { EXTENSION_TO_FILE_FORMAT } from "@pierre/diffs";
import { expect, it } from "vitest";
import { fileIcon } from "../src/lib/file-icons.js";

it("uses the original logo for recognized languages", () => {
  expect(fileIcon("settings.py")).toBe(python);
  expect(fileIcon("config.mjs")).toBe(javascript);
  expect(fileIcon("sidebar.svelte")).toBe(svelte);
  expect(fileIcon("widget.tsx")).toBe(typescript);
  expect(fileIcon("schema.graphql")).toBe(graphql);
  expect(fileIcon("Dockerfile")).toBe(docker);
  expect(fileIcon("app.component.html")).toBe(angular);
});

it("adapts monochrome marks and distinguishes file formats and unknown types", () => {
  expect(fileIcon("MAIN.RS").body).toContain(rust.body);
  expect(fileIcon("lib.rs").body).toContain('fill="currentColor"');
  expect(fileIcon("change.patch")).toBe(fileDiff);
  expect(fileIcon("ledger.beancount").body).toContain(">BEA</text>");
  expect(fileIcon("unknown.bin")).toBe(file);
});

it("has an icon for every filename and extension recognized by the diff", () => {
  for (const name of Object.keys(EXTENSION_TO_FILE_FORMAT)) {
    const icon = fileIcon(name);
    expect(icon, name).not.toBe(file);
    expect(icon.body, name).not.toMatch(/\bstyle=|<style\b/);
  }
});
