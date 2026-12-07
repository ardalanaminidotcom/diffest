import { staticAdapter } from "@builder.io/qwik-city/adapters/static/vite";
import { extendConfig } from "@builder.io/qwik-city/vite";

import baseConfig from "../../vite.config";

export default extendConfig(baseConfig, () => ({
  build: {
    ssr          : true,
    rollupOptions: { input: ["@qwik-city-plan"] },
  },
  plugins: [staticAdapter({ origin: process.env.PAGES_ORIGIN ?? "http://localhost:4173" })],
}));
