import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      include   : ["src/downloads.ts"],
      thresholds: { lines: 80 },
    },
  },
});
