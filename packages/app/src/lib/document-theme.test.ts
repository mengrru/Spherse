import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stubMatchMedia, type MatchMediaController } from "../test/match-media";
import { applyDocumentTheme, normalizeThemeMode, resolveColorScheme } from "./document-theme";

describe("document-theme", () => {
  let media: MatchMediaController | null = null;

  beforeEach(() => {
    delete document.documentElement.dataset.theme;
    document.documentElement.style.colorScheme = "";
    document.head.querySelectorAll('meta[name="theme-color"]').forEach((el) => el.remove());
  });

  afterEach(() => {
    media?.restore();
    media = null;
    delete document.documentElement.dataset.theme;
    document.documentElement.style.colorScheme = "";
    document.head.querySelectorAll('meta[name="theme-color"]').forEach((el) => el.remove());
  });

  it("normalizes valid theme modes and falls back to system", () => {
    expect(normalizeThemeMode("light")).toBe("light");
    expect(normalizeThemeMode("dark")).toBe("dark");
    expect(normalizeThemeMode("system")).toBe("system");
    expect(normalizeThemeMode("invalid")).toBe("system");
    expect(normalizeThemeMode(undefined)).toBe("system");
    expect(normalizeThemeMode(null)).toBe("system");
  });

  it("resolves explicit modes directly and defers system mode to matchMedia", () => {
    media = stubMatchMedia({ "(prefers-color-scheme: dark)": true });
    expect(resolveColorScheme("light")).toBe("light");
    expect(resolveColorScheme("dark")).toBe("dark");
    expect(resolveColorScheme("system")).toBe("dark");

    media.restore();
    media = stubMatchMedia({ "(prefers-color-scheme: dark)": false });
    expect(resolveColorScheme("system")).toBe("light");
  });

  it("applies dataset.theme, colorScheme, and theme-color meta tags for light, dark, and system", () => {
    const lightMeta = document.createElement("meta");
    lightMeta.name = "theme-color";
    lightMeta.content = "#fafafa";
    lightMeta.setAttribute("media", "(prefers-color-scheme: light)");
    const darkMeta = document.createElement("meta");
    darkMeta.name = "theme-color";
    darkMeta.content = "#171717";
    darkMeta.setAttribute("media", "(prefers-color-scheme: dark)");
    document.head.append(lightMeta, darkMeta);

    applyDocumentTheme("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(lightMeta.content).toBe("#171717");
    expect(darkMeta.content).toBe("#171717");

    applyDocumentTheme("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(lightMeta.content).toBe("#fafafa");
    expect(darkMeta.content).toBe("#fafafa");

    applyDocumentTheme("system");
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(document.documentElement.style.colorScheme).toBe("");
    expect(lightMeta.content).toBe("#fafafa");
    expect(darkMeta.content).toBe("#171717");
  });
});
