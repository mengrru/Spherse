import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  define: {
    __SPHERSE_WEB_VERSION__: JSON.stringify("0.1.2"),
    __SPHERSE_WEB_ENV__: JSON.stringify(""),
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("../app/src", import.meta.url)),
    },
  },
  test: {
    environment: "jsdom",
    testTimeout: 15000,
    setupFiles: ["./vitest.setup.ts"],
  },
});
