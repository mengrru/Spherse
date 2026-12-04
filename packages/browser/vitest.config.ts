import { defineConfig } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";

export default defineConfig({
  test: {
    testTimeout: 30000,
    projects: [
      {
        test: {
          name: "browser",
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
