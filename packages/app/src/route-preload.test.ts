import { describe, expect, it } from "vitest";
import {
  loadBrowserPage,
  loadContentBrowserPage,
  loadProjectScope,
  loadWelcomePage,
  resolveRoutePreloadLoaders,
} from "./route-preload";

describe("resolveRoutePreloadLoaders", () => {
  it("resolves exact loaders for project index, chat, content, and browser routes", () => {
    expect(resolveRoutePreloadLoaders("/project/p1")).toEqual([loadProjectScope, loadWelcomePage]);
    expect(resolveRoutePreloadLoaders("/project/p1/")).toEqual([loadProjectScope, loadWelcomePage]);
    expect(resolveRoutePreloadLoaders("/project/p1/chat/s1")).toEqual([loadProjectScope]);
    expect(resolveRoutePreloadLoaders("/project/p1/chat/s1?messageId=5")).toEqual([
      loadProjectScope,
    ]);
    expect(resolveRoutePreloadLoaders("/project/p1/content?path=notes%2Fa.md")).toEqual([
      loadProjectScope,
      loadContentBrowserPage,
    ]);
    expect(resolveRoutePreloadLoaders("/project/p1/browser")).toEqual([
      loadProjectScope,
      loadBrowserPage,
    ]);
  });

  it("returns empty array for root and unmatched project subroutes", () => {
    expect(resolveRoutePreloadLoaders("/")).toEqual([]);
    expect(resolveRoutePreloadLoaders("/?base=https://example.com")).toEqual([]);
    expect(resolveRoutePreloadLoaders("/project/p1/unknown")).toEqual([]);
    expect(resolveRoutePreloadLoaders("/project/p1/content/extra")).toEqual([]);
    expect(resolveRoutePreloadLoaders("/project/p1/browser/extra")).toEqual([]);
  });
});
