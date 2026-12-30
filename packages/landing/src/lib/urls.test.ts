import { describe, expect, it } from "vitest";
import {
  BROWSER_APP_URL,
  GITHUB_RELEASES_LATEST_URL,
  GITHUB_RELEASES_TAG_URL_BASE,
  GITHUB_REPO_URL,
} from "./urls";

describe("lib/urls", () => {
  it("exports browser app url and derives github urls with exact shapes", () => {
    expect(BROWSER_APP_URL).toBe("https://spherse.app");
    expect(GITHUB_REPO_URL).toBe("https://github.com/mengrru/Spherse");
    expect(GITHUB_RELEASES_LATEST_URL).toBe(
      "https://github.com/mengrru/Spherse/releases/latest",
    );
    expect(GITHUB_RELEASES_TAG_URL_BASE).toBe(
      "https://github.com/mengrru/Spherse/releases/tag",
    );
  });
});
