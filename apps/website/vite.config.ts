import { qwikVite } from "@builder.io/qwik/optimizer";
import { qwikCity } from "@builder.io/qwik-city/vite";
import { defineConfig } from "vite";

const pagesPath = process.env.PAGES_BASE_PATH?.replaceAll(/^\/+|\/+$/g, "");

export default defineConfig({
  base   : pagesPath ? `/${ pagesPath }/` : "/",
  plugins: [qwikCity(), qwikVite()],
});
