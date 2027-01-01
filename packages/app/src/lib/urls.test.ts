import { describe, expect, it, vi } from "vitest";
import {
  DOCS_URL,
  DOWNLOAD_PAGE_URL,
  WEB_APP_URL,
} from "./urls";

describe("lib/urls", () => {
  it("derives site urls from the site origins with exact shapes", () => {
    expect(WEB_APP_URL).toBe("https://spherse.mengru.work/web/");
    expect(DOCS_URL).toBe("https://about.spherse.app/docs");
    expect(DOWNLOAD_PAGE_URL).toBe("https://about.spherse.app/download");
  });

  it("points WEB_APP_URL at the dev web environment under the dev client while keeping about site urls", async () => {
    vi.resetModules();
    vi.stubEnv("MODE", "development");
    try {
      const urls = await import("./urls");
      expect(urls.WEB_APP_URL).toBe("https://web-dev.spherse.app/");
      expect(urls.DOCS_URL).toBe("https://about.spherse.app/docs");
      expect(urls.DOWNLOAD_PAGE_URL).toBe("https://about.spherse.app/download");
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
