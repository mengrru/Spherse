import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const loaded: string[] = [];

vi.mock("./layouts/ProjectScope", () => {
  loaded.push("ProjectScope");
  return { ProjectScope: () => null };
});

vi.mock("./pages/WelcomePagePage", () => {
  loaded.push("WelcomePagePage");
  return { WelcomePagePage: () => null };
});

vi.mock("./pages/ContentBrowserPage", () => {
  loaded.push("ContentBrowserPage");
  return { ContentBrowserPage: () => null };
});

vi.mock("./pages/BrowserPage", () => {
  loaded.push("BrowserPage");
  return { BrowserPage: () => null };
});

describe("route-preload", () => {
  beforeEach(() => {
    loaded.length = 0;
    vi.resetModules();
  });

  it("caches preloaded component, deduplicates in-flight loads, and retries after failure", async () => {
    const { getPreloadedComponent, preloadModule } = await import("./route-preload");
    const Comp: ComponentType = () => null;
    let resolveLoad!: (mod: { default: ComponentType }) => void;
    const loader = vi.fn(
      () =>
        new Promise<{ default: ComponentType }>((resolve) => {
          resolveLoad = resolve;
        }),
    );

    expect(getPreloadedComponent(loader)).toBeNull();
    const p1 = preloadModule(loader);
    const p2 = preloadModule(loader);
    expect(p1).toBe(p2);
    expect(loader).toHaveBeenCalledTimes(1);

    resolveLoad({ default: Comp });
    await p1;
    expect(getPreloadedComponent(loader)).toBe(Comp);

    await preloadModule(loader);
    expect(loader).toHaveBeenCalledTimes(1);

    const flakyLoader = vi
      .fn<() => Promise<{ default: ComponentType }>>()
      .mockRejectedValueOnce(new Error("chunk failed"))
      .mockResolvedValueOnce({ default: Comp });

    await preloadModule(flakyLoader);
    expect(getPreloadedComponent(flakyLoader)).toBeNull();

    await preloadModule(flakyLoader);
    expect(getPreloadedComponent(flakyLoader)).toBe(Comp);
    expect(flakyLoader).toHaveBeenCalledTimes(2);
  });

  it("preloads only the modules matching the target project route", async () => {
    const mod1 = await import("./route-preload");
    await mod1.preloadRouteForPath("/");
    expect(loaded).toEqual([]);

    await mod1.preloadRouteForPath("/project/p1/content/invalid");
    expect(loaded).toEqual([]);

    await mod1.preloadRouteForPath("/project/p1/chat/s1");
    expect(loaded).toEqual(["ProjectScope"]);
    expect(mod1.getPreloadedComponent(mod1.loadProjectScope)).not.toBeNull();
    expect(mod1.getPreloadedComponent(mod1.loadWelcomePage)).toBeNull();

    await mod1.preloadRouteForPath("/project/p1");
    expect(loaded).toEqual(["ProjectScope", "WelcomePagePage"]);
    expect(mod1.getPreloadedComponent(mod1.loadWelcomePage)).not.toBeNull();

    await mod1.preloadRouteForPath("/project/p1/content?path=notes.md");
    expect(loaded).toEqual(["ProjectScope", "WelcomePagePage", "ContentBrowserPage"]);
    expect(mod1.getPreloadedComponent(mod1.loadContentBrowserPage)).not.toBeNull();

    await mod1.preloadRouteForPath("/project/p1/browser");
    expect(loaded).toEqual([
      "ProjectScope",
      "WelcomePagePage",
      "ContentBrowserPage",
      "BrowserPage",
    ]);
    expect(mod1.getPreloadedComponent(mod1.loadBrowserPage)).not.toBeNull();
  });
});
