import type { IconifyIcon } from "@iconify/svelte";
import angular from "@iconify-icons/devicon/angular";
import apache from "@iconify-icons/devicon/apache";
import apex from "@iconify-icons/devicon/apex";
import apl from "@iconify-icons/devicon/apl";
import astro from "@iconify-icons/devicon/astro";
import awk from "@iconify-icons/devicon/awk";
import ballerina from "@iconify-icons/devicon/ballerina";
import c from "@iconify-icons/devicon/c";
import cairo from "@iconify-icons/devicon/cairo";
import cassandra from "@iconify-icons/devicon/cassandra";
import clarity from "@iconify-icons/devicon/clarity";
import clojure from "@iconify-icons/devicon/clojure";
import cmake from "@iconify-icons/devicon/cmake";
import cobol from "@iconify-icons/devicon/cobol";
import coffeescript from "@iconify-icons/devicon/coffeescript";
import cplusplus from "@iconify-icons/devicon/cplusplus";
import crystal from "@iconify-icons/devicon/crystal";
import csharp from "@iconify-icons/devicon/csharp";
import css from "@iconify-icons/devicon/css";
import dart from "@iconify-icons/devicon/dart";
import docker from "@iconify-icons/devicon/docker";
import dotnetcore from "@iconify-icons/devicon/dotnetcore";
import elixir from "@iconify-icons/devicon/elixir";
import elm from "@iconify-icons/devicon/elm";
import emacs from "@iconify-icons/devicon/emacs";
import ember from "@iconify-icons/devicon/ember";
import erlang from "@iconify-icons/devicon/erlang";
import fish from "@iconify-icons/devicon/fish";
import fortran from "@iconify-icons/devicon/fortran";
import fsharp from "@iconify-icons/devicon/fsharp";
import git from "@iconify-icons/devicon/git";
import gleam from "@iconify-icons/devicon/gleam";
import go from "@iconify-icons/devicon/go";
import godot from "@iconify-icons/devicon/godot";
import groovy from "@iconify-icons/devicon/groovy";
import handlebars from "@iconify-icons/devicon/handlebars";
import haskell from "@iconify-icons/devicon/haskell";
import haxe from "@iconify-icons/devicon/haxe";
import html5 from "@iconify-icons/devicon/html5";
import java from "@iconify-icons/devicon/java";
import javascript from "@iconify-icons/devicon/javascript";
import jinja from "@iconify-icons/devicon/jinja";
import json from "@iconify-icons/devicon/json";
import julia from "@iconify-icons/devicon/julia";
import kotlin from "@iconify-icons/devicon/kotlin";
import laravel from "@iconify-icons/devicon/laravel";
import llvm from "@iconify-icons/devicon/llvm";
import lua from "@iconify-icons/devicon/lua";
import luau from "@iconify-icons/devicon/luau";
import markdown from "@iconify-icons/devicon/markdown";
import matlab from "@iconify-icons/devicon/matlab";
import nginx from "@iconify-icons/devicon/nginx";
import nim from "@iconify-icons/devicon/nim";
import nixos from "@iconify-icons/devicon/nixos";
import ocaml from "@iconify-icons/devicon/ocaml";
import odin from "@iconify-icons/devicon/odin";
import perl from "@iconify-icons/devicon/perl";
import php from "@iconify-icons/devicon/php";
import plsql from "@iconify-icons/devicon/plsql";
import postcss from "@iconify-icons/devicon/postcss";
import powershell from "@iconify-icons/devicon/powershell";
import prisma from "@iconify-icons/devicon/prisma";
import prolog from "@iconify-icons/devicon/prolog";
import pug from "@iconify-icons/devicon/pug";
import purescript from "@iconify-icons/devicon/purescript";
import python from "@iconify-icons/devicon/python";
import qt from "@iconify-icons/devicon/qt";
import r from "@iconify-icons/devicon/r";
import racket from "@iconify-icons/devicon/racket";
import ruby from "@iconify-icons/devicon/ruby";
import rust from "@iconify-icons/devicon/rust";
import sass from "@iconify-icons/devicon/sass";
import scala from "@iconify-icons/devicon/scala";
import solidity from "@iconify-icons/devicon/solidity";
import stylus from "@iconify-icons/devicon/stylus";
import svelte from "@iconify-icons/devicon/svelte";
import swift from "@iconify-icons/devicon/swift";
import systemd from "@iconify-icons/devicon/systemd";
import terraform from "@iconify-icons/devicon/terraform";
import tex from "@iconify-icons/devicon/tex";
import toml from "@iconify-icons/devicon/toml";
import typescript from "@iconify-icons/devicon/typescript";
import typst from "@iconify-icons/devicon/typst";
import vala from "@iconify-icons/devicon/vala";
import verilog from "@iconify-icons/devicon/verilog";
import vim from "@iconify-icons/devicon/vim";
import visualbasic from "@iconify-icons/devicon/visualbasic";
import vlang from "@iconify-icons/devicon/vlang";
import vuejs from "@iconify-icons/devicon/vuejs";
import vyper from "@iconify-icons/devicon/vyper";
import wasm from "@iconify-icons/devicon/wasm";
import wolfram from "@iconify-icons/devicon/wolfram";
import xml from "@iconify-icons/devicon/xml";
import yaml from "@iconify-icons/devicon/yaml";
import zig from "@iconify-icons/devicon/zig";
import zsh from "@iconify-icons/devicon/zsh";
import asciidoctor from "@iconify-icons/logos/asciidoctor";
import cucumber from "@iconify-icons/logos/cucumber";
import graphql from "@iconify-icons/logos/graphql";
import hack from "@iconify-icons/logos/hack";
import haml from "@iconify-icons/logos/haml";
import imba from "@iconify-icons/logos/imba";
import less from "@iconify-icons/logos/less";
import lit from "@iconify-icons/logos/lit";
import marko from "@iconify-icons/logos/marko";
import mdx from "@iconify-icons/logos/mdx";
import mermaid from "@iconify-icons/logos/mermaid";
import nextflow from "@iconify-icons/logos/nextflow";
import puppet from "@iconify-icons/logos/puppet";
import splunk from "@iconify-icons/logos/splunk";
import file from "@iconify-icons/lucide/file";
import fileArchive from "@iconify-icons/lucide/file-archive";
import fileCog from "@iconify-icons/lucide/file-cog";
import fileDiff from "@iconify-icons/lucide/file-diff";
import fileImage from "@iconify-icons/lucide/file-image";
import fileSpreadsheet from "@iconify-icons/lucide/file-spreadsheet";
import fileText from "@iconify-icons/lucide/file-text";
import users from "@iconify-icons/lucide/users";
import { getFiletypeFromFileName } from "@pierre/diffs";

function themeMonochrome(icon: IconifyIcon): IconifyIcon {
  return {
    ...icon,
    body: `<g fill="currentColor">${ icon.body }</g>`,
  };
}

// Devicon and Iconify Logos ship locally. Variant grammars share their parent language's artwork.
const iconGroups = [
  [angular, "angular-html angular-ts"],
  [apache, "apache"],
  [apex, "apex"],
  [apl, "apl"],
  [asciidoctor, "asciidoc"],
  [astro, "astro"],
  [themeMonochrome(awk), "awk"],
  [ballerina, "ballerina"],
  [c, "c"],
  [cairo, "cairo"],
  [cassandra, "cql"],
  [clarity, "clarity"],
  [clojure, "clojure"],
  [cmake, "cmake"],
  [themeMonochrome(cobol), "cobol"],
  [coffeescript, "coffeescript"],
  [cplusplus, "cpp"],
  [themeMonochrome(crystal), "crystal"],
  [csharp, "csharp"],
  [css, "css"],
  [cucumber, "gherkin"],
  [dart, "dart"],
  [docker, "dockerfile"],
  [dotnetcore, "razor"],
  [elixir, "elixir"],
  [elm, "elm"],
  [emacs, "emacs-lisp"],
  [ember, "glimmer-js glimmer-ts"],
  [erlang, "erlang"],
  [fish, "fish"],
  [fortran, "f03 f08 f18 f77 fortran-fixed-form fortran-free-form"],
  [fsharp, "fsharp"],
  [git, "git-commit git-rebase"],
  [gleam, "gleam"],
  [go, "go"],
  [godot, "gdresource gdscript gdshader"],
  [graphql, "graphql"],
  [groovy, "groovy"],
  [hack, "hack"],
  [haml, "haml"],
  [themeMonochrome(handlebars), "handlebars"],
  [haskell, "haskell"],
  [haxe, "haxe hxml"],
  [html5, "html"],
  [imba, "imba"],
  [java, "java"],
  [javascript, "javascript jsx"],
  [jinja, "jinja"],
  [json, "json json5 jsonc jsonl"],
  [julia, "julia"],
  [kotlin, "kotlin kts"],
  [laravel, "blade"],
  [less, "less"],
  [lit, "lit"],
  [llvm, "llvm"],
  [lua, "lua"],
  [luau, "luau"],
  [themeMonochrome(markdown), "markdown mdc"],
  [marko, "marko"],
  [matlab, "matlab"],
  [mdx, "mdx"],
  [mermaid, "mermaid"],
  [nextflow, "nextflow"],
  [nginx, "nginx"],
  [nim, "nim"],
  [nixos, "nix"],
  [ocaml, "ocaml"],
  [odin, "odin"],
  [perl, "perl"],
  [php, "php"],
  [plsql, "plsql"],
  [postcss, "postcss"],
  [powershell, "powershell"],
  [prisma, "prisma"],
  [prolog, "prolog"],
  [pug, "pug"],
  [puppet, "puppet"],
  [purescript, "purescript"],
  [python, "python"],
  [qt, "qml qmldir qss"],
  [r, "r"],
  [racket, "racket"],
  [ruby, "ruby"],
  [themeMonochrome(rust), "rust"],
  [sass, "sass scss"],
  [scala, "scala"],
  [themeMonochrome(solidity), "solidity"],
  [splunk, "splunk"],
  [stylus, "stylus"],
  [svelte, "svelte"],
  [swift, "swift"],
  [systemd, "systemd"],
  [terraform, "tf tfvars"],
  [themeMonochrome(tex), "tex"],
  [toml, "toml"],
  [typescript, "tsx typescript"],
  [typst, "typst"],
  [vala, "vala"],
  [verilog, "verilog"],
  [vim, "vimscript"],
  [visualbasic, "vb"],
  [vlang, "v"],
  [vuejs, "vue vue-vine"],
  [vyper, "vyper"],
  [wasm, "wasm"],
  [wolfram, "wolfram"],
  [xml, "xml"],
  [yaml, "yaml yml"],
  [zig, "zig"],
  [zsh, "zsh"],
  [fileCog, "dotenv ini properties"],
  [fileDiff, "diff"],
  [fileSpreadsheet, "csv tsv"],
  [fileText, "log"],
  [users, "codeowners"],
] as const;

const languageIcons = new Map<string, IconifyIcon>();
for (const [icon, languages] of iconGroups) {
  const ids = languages.split(" ");
  for (const id of ids) languageIcons.set(id, icon);
}

const otherIcons = new Map([
  ["txt", fileText],
  ...["avif", "gif", "ico", "jpeg", "jpg", "png", "svg", "webp"].map(extension => [extension, fileImage] as const),
  ...["gz", "tar", "xz", "zip"].map(extension => [extension, fileArchive] as const),
]);

function languageBadge(language: string): IconifyIcon {
  // A recognized grammar without artwork still has a local, identifiable badge.
  const letters = language.toUpperCase().replaceAll(/[^\p{L}\p{N}]/gu, "");
  const abbreviation = letters.match(/^[\p{L}\p{N}]{1,3}/u)?.[0] ?? "?";
  const icon = {
    body: '<rect x="1" y="3" width="22" height="18" rx="3" fill="none" stroke="var(--ui-accent)" />'
      + '<text x="12" y="12" text-anchor="middle" dominant-baseline="central"'
      + ` fill="var(--ui-accent)" font-family="monospace" font-weight="bold" font-size="10">${ abbreviation }</text>`,
    width : 24,
    height: 24,
  };
  languageIcons.set(language, icon);
  return icon;
}

function fileIcon(name: string): IconifyIcon {
  const lowercase = name.toLowerCase();
  const extension = lowercase.match(/\.([^.]+)$/)?.[1] ?? "";
  const detected = getFiletypeFromFileName(name);
  const language = detected === "text" ? getFiletypeFromFileName(lowercase) : detected;
  if (language !== "text") return languageIcons.get(language) ?? languageBadge(language);

  return otherIcons.get(extension) ?? file;
}

export { fileIcon };
