import { describe, expect, it, vi } from "vitest";
import {
  cleanupOldNavCaches,
  handleAppNavigation,
  isAppEntryNavigation,
  navCacheName,
  normalizeAssetBase,
  type NavCache,
  type NavCacheStorage,
} from "../sw/navigation.js";

function createMemoryCacheStorage(): {
  storage: NavCacheStorage;
  stores: Map<string, Map<string, Response>>;
  matchCalls: Array<{ cacheName: string; key: string; options?: CacheQueryOptions }>;
} {
  const stores = new Map<string, Map<string, Response>>();
  const matchCalls: Array<{ cacheName: string; key: string; options?: CacheQueryOptions }> = [];

  const getStore = (cacheName: string): Map<string, Response> => {
    let store = stores.get(cacheName);
    if (!store) {
      store = new Map();
      stores.set(cacheName, store);
    }
    return store;
  };

  const storage: NavCacheStorage = {
    async open(cacheName: string): Promise<NavCache> {
      const store = getStore(cacheName);
      return {
        async match(request: RequestInfo | URL, options?: CacheQueryOptions): Promise<Response | undefined> {
          const key = typeof request === "string" ? request : request instanceof URL ? request.href : request.url;
          matchCalls.push({ cacheName, key, options });
          const hit = store.get(key);
          return hit ? hit.clone() : undefined;
        },
        async put(request: RequestInfo | URL, response: Response): Promise<void> {
          const key = typeof request === "string" ? request : request instanceof URL ? request.href : request.url;
          store.set(key, response.clone());
        },
      };
    },
    async keys(): Promise<readonly string[]> {
      return [...stores.keys()];
    },
    async delete(cacheName: string): Promise<boolean> {
      return stores.delete(cacheName);
    },
  };

  return { storage, stores, matchCalls };
}

describe("normalizeAssetBase and navCacheName", () => {
  it("normalizes empty, relative, and subpath bases", () => {
    expect(normalizeAssetBase(undefined)).toBe("/");
    expect(normalizeAssetBase("")).toBe("/");
    expect(normalizeAssetBase("./")).toBe("/");
    expect(normalizeAssetBase("/")).toBe("/");
    expect(normalizeAssetBase("/dev/browser")).toBe("/dev/browser/");
    expect(normalizeAssetBase("/dev/browser/")).toBe("/dev/browser/");
  });

  it("scopes cache names by normalized base", () => {
    expect(navCacheName("/")).toBe("spherse-nav-v1:/");
    expect(navCacheName("/dev/browser")).toBe("spherse-nav-v1:/dev/browser/");
  });
});

describe("isAppEntryNavigation", () => {
  const navGet = { mode: "navigate" as RequestMode, method: "GET" };

  it("matches root and index.html entry navigations with or without query strings", () => {
    expect(isAppEntryNavigation(navGet, new URL("https://spherse.app/"), "https://spherse.app", "/")).toBe(true);
    expect(isAppEntryNavigation(navGet, new URL("https://spherse.app/?auth=signed_in"), "https://spherse.app", "/")).toBe(true);
    expect(isAppEntryNavigation(navGet, new URL("https://spherse.app/index.html"), "https://spherse.app", "/")).toBe(true);
    expect(
      isAppEntryNavigation(navGet, new URL("https://spherse.mengru.work/dev/browser/"), "https://spherse.mengru.work", "/dev/browser/"),
    ).toBe(true);
    expect(
      isAppEntryNavigation(
        navGet,
        new URL("https://spherse.mengru.work/dev/browser/index.html?x=1"),
        "https://spherse.mengru.work",
        "/dev/browser/",
      ),
    ).toBe(true);
  });

  it("does not match subpath without trailing slash to preserve 301 redirect", () => {
    expect(
      isAppEntryNavigation(navGet, new URL("https://spherse.mengru.work/dev/browser"), "https://spherse.mengru.work", "/dev/browser/"),
    ).toBe(false);
  });

  it("rejects non-navigate, non-GET, cross-origin, and non-entry paths", () => {
    expect(
      isAppEntryNavigation({ mode: "cors", method: "GET" }, new URL("https://spherse.app/"), "https://spherse.app", "/"),
    ).toBe(false);
    expect(
      isAppEntryNavigation({ mode: "navigate", method: "POST" }, new URL("https://spherse.app/"), "https://spherse.app", "/"),
    ).toBe(false);
    expect(
      isAppEntryNavigation(navGet, new URL("https://other.example/"), "https://spherse.app", "/"),
    ).toBe(false);
    expect(
      isAppEntryNavigation(navGet, new URL("https://spherse.app/api/projects/p1/preview/a.html"), "https://spherse.app", "/"),
    ).toBe(false);
    expect(
      isAppEntryNavigation(navGet, new URL("https://spherse.app/sandbox/bridge.html"), "https://spherse.app", "/"),
    ).toBe(false);
    expect(
      isAppEntryNavigation(navGet, new URL("https://spherse.app/assets/main.js"), "https://spherse.app", "/"),
    ).toBe(false);
    expect(
      isAppEntryNavigation(navGet, new URL("https://spherse.app/sw.js"), "https://spherse.app", "/"),
    ).toBe(false);
  });
});

describe("handleAppNavigation", () => {
  it("fetches with cache no-store and forwards Accept without conditional cache headers", async () => {
    const captured: Request[] = [];
    const { storage, stores } = createMemoryCacheStorage();
    const request = new Request("https://spherse.app/index.html?auth=signed_in", {
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "If-None-Match": '"stale-etag"',
        "If-Modified-Since": "Wed, 21 Oct 2015 07:28:00 GMT",
        "Cache-Control": "max-age=3600",
      },
    });

    const result = await handleAppNavigation({
      request,
      origin: "https://spherse.app",
      base: "/",
      caches: storage,
      fetchImpl: async (outbound) => {
        captured.push(outbound);
        return new Response("<!doctype html><html><body>fresh</body></html>", {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "content-encoding": "br",
            "content-length": "999",
            vary: "Accept-Encoding, *",
          },
        });
      },
    });

    expect(captured).toHaveLength(1);
    const outbound = captured[0]!;
    expect(outbound.url).toBe("https://spherse.app/index.html?auth=signed_in");
    expect(outbound.method).toBe("GET");
    expect(outbound.cache).toBe("no-store");
    expect(outbound.credentials).toBe("same-origin");
    expect(outbound.redirect).toBe("follow");
    expect(outbound.headers.get("accept")).toBe("text/html,application/xhtml+xml");
    expect(outbound.headers.get("if-none-match")).toBeNull();
    expect(outbound.headers.get("if-modified-since")).toBeNull();
    expect(outbound.headers.get("cache-control")).toBeNull();

    expect(result.response.status).toBe(200);
    expect(result.response.redirected).toBe(false);
    expect(result.response.headers.get("content-encoding")).toBeNull();
    expect(result.response.headers.get("content-length")).toBeNull();
    expect(await result.response.text()).toBe("<!doctype html><html><body>fresh</body></html>");

    await result.cacheWrite;
    const cachedMap = stores.get("spherse-nav-v1:/");
    expect(cachedMap).toBeDefined();
    expect([...cachedMap!.keys()]).toEqual(["https://spherse.app/"]);
    const cached = cachedMap!.get("https://spherse.app/")!;
    expect(cached.headers.get("vary")).toBeNull();
    expect(cached.headers.get("content-encoding")).toBeNull();
    expect(cached.headers.get("content-length")).toBeNull();
    expect(await cached.text()).toBe("<!doctype html><html><body>fresh</body></html>");
  });

  it("uses default Accept header when incoming request has none", async () => {
    const captured: Request[] = [];
    const result = await handleAppNavigation({
      request: new Request("https://spherse.app/"),
      origin: "https://spherse.app",
      base: "/",
      caches: null,
      fetchImpl: async (outbound) => {
        captured.push(outbound);
        return new Response("<html>ok</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      },
    });
    expect(captured[0]!.headers.get("accept")).toContain("text/html");
    expect(await result.response.text()).toBe("<html>ok</html>");
  });

  it("clears redirected flag when upstream followed a redirect", async () => {
    const { storage } = createMemoryCacheStorage();
    const result = await handleAppNavigation({
      request: new Request("https://spherse.app/index.html"),
      origin: "https://spherse.app",
      base: "/",
      caches: storage,
      fetchImpl: async () => {
        const res = new Response("<html>redirected-target</html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
        Object.defineProperty(res, "redirected", { value: true });
        return res;
      },
    });

    expect(result.response.redirected).toBe(false);
    expect(await result.response.text()).toBe("<html>redirected-target</html>");
    await result.cacheWrite;
  });

  it("handles null-body responses without throwing and does not cache them", async () => {
    const { storage, stores } = createMemoryCacheStorage();
    const result = await handleAppNavigation({
      request: new Request("https://spherse.app/"),
      origin: "https://spherse.app",
      base: "/",
      caches: storage,
      fetchImpl: async () => new Response(null, { status: 204 }),
    });

    expect(result.response.status).toBe(204);
    expect(result.cacheWrite).toBeUndefined();
    expect(stores.size).toBe(0);
  });

  it("does not cache non-200 or non-HTML responses", async () => {
    const { storage, stores } = createMemoryCacheStorage();

    const partial = await handleAppNavigation({
      request: new Request("https://spherse.app/"),
      origin: "https://spherse.app",
      base: "/",
      caches: storage,
      fetchImpl: async () =>
        new Response("<html>partial</html>", {
          status: 206,
          headers: { "content-type": "text/html" },
        }),
    });
    expect(partial.response.status).toBe(206);
    expect(partial.cacheWrite).toBeUndefined();

    const json = await handleAppNavigation({
      request: new Request("https://spherse.app/"),
      origin: "https://spherse.app",
      base: "/",
      caches: storage,
      fetchImpl: async () =>
        new Response('{"ok":true}', {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    expect(json.response.status).toBe(200);
    expect(json.cacheWrite).toBeUndefined();
    expect(stores.size).toBe(0);
  });

  it("falls back to canonical cache on network error or 5xx with ignoreVary", async () => {
    const { storage, matchCalls } = createMemoryCacheStorage();
    const initial = await handleAppNavigation({
      request: new Request("https://spherse.app/"),
      origin: "https://spherse.app",
      base: "/",
      caches: storage,
      fetchImpl: async () =>
        new Response("<html>cached-shell</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    });
    await initial.cacheWrite;

    const offline = await handleAppNavigation({
      request: new Request("https://spherse.app/?from=jetsam"),
      origin: "https://spherse.app",
      base: "/",
      caches: storage,
      fetchImpl: async () => {
        throw new TypeError("network down");
      },
    });
    expect(await offline.response.text()).toBe("<html>cached-shell</html>");

    const serverErr = await handleAppNavigation({
      request: new Request("https://spherse.app/index.html"),
      origin: "https://spherse.app",
      base: "/",
      caches: storage,
      fetchImpl: async () => new Response("bad gateway", { status: 502 }),
    });
    expect(serverErr.response.status).toBe(200);
    expect(await serverErr.response.text()).toBe("<html>cached-shell</html>");

    expect(matchCalls).toEqual([
      { cacheName: "spherse-nav-v1:/", key: "https://spherse.app/", options: { ignoreVary: true } },
      { cacheName: "spherse-nav-v1:/", key: "https://spherse.app/", options: { ignoreVary: true } },
    ]);
  });

  it("rethrows network error and returns sanitized error response when cache is empty", async () => {
    const { storage } = createMemoryCacheStorage();

    await expect(
      handleAppNavigation({
        request: new Request("https://spherse.app/"),
        origin: "https://spherse.app",
        base: "/",
        caches: storage,
        fetchImpl: async () => {
          throw new TypeError("offline");
        },
      }),
    ).rejects.toThrow("offline");

    const errRes = await handleAppNavigation({
      request: new Request("https://spherse.app/"),
      origin: "https://spherse.app",
      base: "/",
      caches: storage,
      fetchImpl: async () => {
        const res = new Response("upstream error", {
          status: 503,
          headers: { "content-encoding": "gzip" },
        });
        Object.defineProperty(res, "redirected", { value: true });
        return res;
      },
    });
    expect(errRes.response.status).toBe(503);
    expect(errRes.response.redirected).toBe(false);
    expect(errRes.response.headers.get("content-encoding")).toBeNull();
    expect(await errRes.response.text()).toBe("upstream error");
  });

  it("tolerates CacheStorage failures without failing navigation", async () => {
    const brokenStorage: NavCacheStorage = {
      open: vi.fn(async () => {
        throw new Error("QuotaExceededError");
      }),
      keys: vi.fn(async () => {
        throw new Error("StorageError");
      }),
      delete: vi.fn(async () => {
        throw new Error("StorageError");
      }),
    };

    const result = await handleAppNavigation({
      request: new Request("https://spherse.app/"),
      origin: "https://spherse.app",
      base: "/",
      caches: brokenStorage,
      fetchImpl: async () =>
        new Response("<html>still-works</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    });

    expect(await result.response.text()).toBe("<html>still-works</html>");
    await expect(result.cacheWrite).resolves.toBeUndefined();
  });
});

describe("cleanupOldNavCaches", () => {
  it("deletes only stale nav caches for the current base and preserves other scopes and workbox caches", async () => {
    const { storage, stores } = createMemoryCacheStorage();
    stores.set("spherse-nav-v0:/", new Map());
    stores.set("spherse-nav-v1:/", new Map());
    stores.set("spherse-nav-v0:/dev/browser/", new Map());
    stores.set("workbox-precache-v2-https://spherse.mengru.work/web/", new Map());

    await cleanupOldNavCaches(storage, "/");

    expect([...stores.keys()].sort()).toEqual([
      "spherse-nav-v0:/dev/browser/",
      "spherse-nav-v1:/",
      "workbox-precache-v2-https://spherse.mengru.work/web/",
    ]);
  });

  it("swallows CacheStorage errors during cleanup", async () => {
    const brokenStorage: NavCacheStorage = {
      open: vi.fn(),
      keys: vi.fn(async () => {
        throw new Error("SecurityError");
      }),
      delete: vi.fn(),
    };
    await expect(cleanupOldNavCaches(brokenStorage, "/")).resolves.toBeUndefined();
  });
});
