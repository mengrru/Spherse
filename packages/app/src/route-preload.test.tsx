import { render, screen, waitFor } from "@testing-library/react";
import { useEffect, type ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@spherse/i18n/react";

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

  it("renders preloaded routes synchronously and does not remount mounted lazy routes when preload finishes later", async () => {
    const { preloadModule } = await import("./route-preload");
    const { createLazyRouteElement } = await import("./router");

    const preloadedMounts = vi.fn();
    function PreloadedView() {
      useEffect(() => {
        preloadedMounts();
      }, []);
      return <div data-testid="preloaded-view">ready</div>;
    }
    const preloadedLoader = vi.fn(async () => ({ default: PreloadedView }));
    await preloadModule(preloadedLoader);

    const preloadedEl = createLazyRouteElement(preloadedLoader);
    const { unmount } = render(<I18nProvider locale="zh-CN">{preloadedEl}</I18nProvider>);
    expect(screen.getByTestId("preloaded-view")).toBeInTheDocument();
    expect(preloadedMounts).toHaveBeenCalledTimes(1);
    expect(preloadedLoader).toHaveBeenCalledTimes(1);
    unmount();

    const lazyMounts = vi.fn();
    function LazyView() {
      useEffect(() => {
        lazyMounts();
      }, []);
      return <div data-testid="lazy-view">lazy</div>;
    }
    const lazyLoader = vi.fn(async () => ({ default: LazyView }));
    const lazyEl = createLazyRouteElement(lazyLoader);

    const { rerender } = render(
      <I18nProvider locale="zh-CN">
        <div data-tick="1">{lazyEl}</div>
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("lazy-view")).toBeInTheDocument();
    });
    expect(lazyMounts).toHaveBeenCalledTimes(1);

    await preloadModule(lazyLoader);
    rerender(
      <I18nProvider locale="zh-CN">
        <div data-tick="2">{lazyEl}</div>
      </I18nProvider>,
    );
    expect(screen.getByTestId("lazy-view")).toBeInTheDocument();
    expect(lazyMounts).toHaveBeenCalledTimes(1);
  });
});
