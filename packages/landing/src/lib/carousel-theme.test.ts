import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  preloadCarouselThemes,
  resetCarouselThemeForTest,
  setCarouselTheme,
} from "./carousel-theme";

function stylesheetLinks(): HTMLLinkElement[] {
  return [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
}

function preloadLinks(): HTMLLinkElement[] {
  return [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="preload"]')];
}

describe("lib/carousel-theme", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.head.innerHTML = "";
    resetCarouselThemeForTest();
  });

  afterEach(() => {
    resetCarouselThemeForTest();
    document.head.innerHTML = "";
    vi.useRealTimers();
  });

  it("deduplicates preload link insertions", () => {
    preloadCarouselThemes(["/a.css", "/b.css", "/a.css"]);
    preloadCarouselThemes(["/b.css", "/c.css"]);
    expect(preloadLinks().map((l) => l.getAttribute("href"))).toEqual([
      "/a.css",
      "/b.css",
      "/c.css",
    ]);
  });

  it("keeps previous stylesheet mounted until next stylesheet loads", () => {
    setCarouselTheme("/a.css");
    const first = stylesheetLinks()[0];
    first.dispatchEvent(new Event("load"));

    setCarouselTheme("/b.css");
    expect(stylesheetLinks().map((l) => l.getAttribute("href"))).toEqual(["/a.css", "/b.css"]);

    const second = stylesheetLinks()[1];
    second.dispatchEvent(new Event("load"));
    expect(stylesheetLinks().map((l) => l.getAttribute("href"))).toEqual(["/b.css"]);
  });

  it("deduplicates repeated calls while a stylesheet swap is in flight", () => {
    setCarouselTheme("/a.css");
    setCarouselTheme("/a.css");
    expect(stylesheetLinks()).toHaveLength(1);

    stylesheetLinks()[0].dispatchEvent(new Event("load"));
    setCarouselTheme("/a.css");
    expect(stylesheetLinks()).toHaveLength(1);
  });

  it("preserves the active stylesheet on load error and allows retrying the failed href", () => {
    setCarouselTheme("/a.css");
    stylesheetLinks()[0].dispatchEvent(new Event("load"));

    setCarouselTheme("/b.css");
    const failed = stylesheetLinks()[1];
    failed.dispatchEvent(new Event("error"));
    expect(stylesheetLinks().map((l) => l.getAttribute("href"))).toEqual(["/a.css"]);

    setCarouselTheme("/b.css");
    expect(stylesheetLinks().map((l) => l.getAttribute("href"))).toEqual(["/a.css", "/b.css"]);
    stylesheetLinks()[1].dispatchEvent(new Event("load"));
    expect(stylesheetLinks().map((l) => l.getAttribute("href"))).toEqual(["/b.css"]);
  });

  it("discards superseded in-flight swaps during rapid switching", () => {
    setCarouselTheme("/a.css");
    stylesheetLinks()[0].dispatchEvent(new Event("load"));

    setCarouselTheme("/b.css");
    setCarouselTheme("/c.css");
    expect(stylesheetLinks().map((l) => l.getAttribute("href"))).toEqual(["/a.css", "/c.css"]);

    stylesheetLinks()[1].dispatchEvent(new Event("load"));
    expect(stylesheetLinks().map((l) => l.getAttribute("href"))).toEqual(["/c.css"]);
  });
});
