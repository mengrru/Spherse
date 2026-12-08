import { describe, expect, it } from "vitest";
import { isAllowedExternalUrl, isAllowedWindowNavigation } from "./window.js";

describe("window navigation and external URL guards", () => {
  it("allows dev origin navigations and blocks foreign origins", () => {
    expect(
      isAllowedWindowNavigation(
        "http://localhost:5173/#/project/p1",
        "http://localhost:5173",
        "/app/dist/renderer/index.html",
      ),
    ).toBe(true);
    expect(
      isAllowedWindowNavigation(
        "https://evil.example/",
        "http://localhost:5173",
        "/app/dist/renderer/index.html",
      ),
    ).toBe(false);
  });

  it("allows packaged file:// renderer index.html with query/hash and blocks other local files or remote URLs", () => {
    const htmlPath = "/Applications/Spherse.app/Contents/Resources/renderer/index.html";
    expect(
      isAllowedWindowNavigation(
        `file://${htmlPath}?e2e=12345#/project/p1/chat/s1`,
        undefined,
        htmlPath,
        "darwin",
      ),
    ).toBe(true);
    expect(
      isAllowedWindowNavigation(
        "file:///etc/passwd",
        undefined,
        htmlPath,
        "darwin",
      ),
    ).toBe(false);
    expect(
      isAllowedWindowNavigation(
        "https://evil.example/",
        undefined,
        htmlPath,
        "darwin",
      ),
    ).toBe(false);
  });

  it("matches file:// paths case-insensitively on Windows", () => {
    expect(
      isAllowedWindowNavigation(
        "file:///c:/Users/Test/Spherse/renderer/index.html?e2e=1#/home",
        undefined,
        "C:\\Users\\Test\\Spherse\\renderer\\index.html",
        "win32",
      ),
    ).toBe(true);
  });

  it("restricts external URLs to http/https/mailto/tel", () => {
    expect(isAllowedExternalUrl("https://spherse.org")).toBe(true);
    expect(isAllowedExternalUrl("mailto:hi@spherse.org")).toBe(true);
    expect(isAllowedExternalUrl("file:///Applications/Calculator.app")).toBe(false);
    expect(isAllowedExternalUrl("javascript:alert(1)")).toBe(false);
  });
});
