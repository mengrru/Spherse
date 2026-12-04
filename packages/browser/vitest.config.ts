import { defineConfig } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "node",
          environment: "node",
          testTimeout: 30000,
          include: ["src/**/__tests__/**/*.node.test.ts"],
        },
      },
      {
        test: {
          name: "browser",
          testTimeout: 30000,
          include: ["src/**/__tests__/**/*.browser.test.ts"],
          browser: {
            provider: playwright(),
            enabled: true,
            headless: true,
            instances: [{ browser: "chromium" }],
          },
        },
      },
    ],
  },
});
