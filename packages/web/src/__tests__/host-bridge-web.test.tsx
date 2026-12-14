import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WEB_CONNECTION_STORAGE_KEY,
  clearWebConnection,
  createCandidateWebHostBridge,
  createWebHostBridge,
  isDevDeployPath,
  persistWebConnection,
  readWebConnection,
  resolveScopedStorageKey,
  resolveWebChannel,
} from "../host-bridge-web";

describe("channel & storage key resolution", () => {
  it("detects dev deploy paths and scopes storage keys with :dev suffix", () => {
    expect(isDevDeployPath("/dev/web")).toBe(true);
    expect(isDevDeployPath("/dev/web/")).toBe(true);
    expect(isDevDeployPath("/dev/web/index.html")).toBe(true);
    expect(isDevDeployPath("/web/")).toBe(false);
    expect(isDevDeployPath("/")).toBe(false);

    expect(resolveScopedStorageKey("spherse:connection", "/dev/web/")).toBe("spherse:connection:dev");
    expect(resolveScopedStorageKey("spherse:connection", "/web/")).toBe("spherse:connection");
  });

  it("resolves local, dev, and prod release channels accurately", () => {
    expect(
      resolveWebChannel({ pathname: "/web/", hostname: "spherse.mengru.work", mode: "development" }),
    ).toBe("local");
    expect(
      resolveWebChannel({ pathname: "/web/", hostname: "localhost", mode: "production" }),
    ).toBe("local");
    expect(
      resolveWebChannel({ pathname: "/web/", hostname: "127.0.0.1", mode: "production" }),
    ).toBe("local");
    expect(
      resolveWebChannel({ pathname: "/dev/web/", hostname: "spherse.mengru.work", mode: "production" }),
    ).toBe("dev");
    expect(
      resolveWebChannel({ pathname: "/web/", hostname: "spherse.mengru.work", mode: "production" }),
    ).toBe("prod");
  });
});

describe("connection persistence and validation", () => {
  beforeEach(() => {
    localStorage.clear();
    clearWebConnection();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    clearWebConnection();
  });

  it("persists normalized valid connections and reads them back", () => {
    expect(
      persistWebConnection({ baseUrl: "https://Demo.Example.com///", token: "  tok-1  " }),
    ).toBe(true);
    expect(readWebConnection()).toEqual({
      baseUrl: "https://demo.example.com",
      token: "tok-1",
    });
  });

  it("rejects stored plaintext remote http:// or corrupted payloads fail-closed", () => {
    localStorage.setItem(
      WEB_CONNECTION_STORAGE_KEY,
      JSON.stringify({ baseUrl: "http://remote.example.com", token: "tok" }),
    );
    expect(readWebConnection()).toBeNull();

    localStorage.setItem(WEB_CONNECTION_STORAGE_KEY, JSON.stringify({ baseUrl: 123, token: "tok" }));
    expect(readWebConnection()).toBeNull();

    localStorage.setItem(WEB_CONNECTION_STORAGE_KEY, JSON.stringify({ baseUrl: "https://a.com", token: "   " }));
    expect(readWebConnection()).toBeNull();

    localStorage.setItem(WEB_CONNECTION_STORAGE_KEY, "{not-json");
    expect(readWebConnection()).toBeNull();
  });

  it("falls back to in-memory connection even when localStorage already holds an old or legacy connection and setItem throws", () => {
    persistWebConnection({ baseUrl: "https://old.example.com", token: "tok-old" });
    const setItemSpy = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });

    expect(
      persistWebConnection({ baseUrl: "https://fallback.example.com", token: "tok-mem" }),
    ).toBe(false);
    expect(readWebConnection()).toEqual({
      baseUrl: "https://fallback.example.com",
      token: "tok-mem",
    });

    setItemSpy.mockRestore();
    localStorage.setItem(
      WEB_CONNECTION_STORAGE_KEY,
      JSON.stringify({ baseUrl: "http://legacy-plain.example.com", token: "tok-legacy" }),
    );
    const setItemSpy2 = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    expect(
      persistWebConnection({ baseUrl: "https://new-after-legacy.example.com", token: "tok-2" }),
    ).toBe(false);
    expect(readWebConnection()).toEqual({
      baseUrl: "https://new-after-legacy.example.com",
      token: "tok-2",
    });

    clearWebConnection();
    expect(readWebConnection()).toBeNull();
    setItemSpy2.mockRestore();
  });

  it("swallows localStorage.removeItem errors inside clearWebConnection", () => {
    vi.spyOn(localStorage, "removeItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    expect(() => clearWebConnection()).not.toThrow();
  });
});

describe("createWebHostBridge", () => {
  const originalFetch = globalThis.fetch;
  const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
  const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

  beforeEach(() => {
    localStorage.clear();
    clearWebConnection();
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    if (originalCreateObjectURL) {
      Object.defineProperty(URL, "createObjectURL", originalCreateObjectURL);
    } else {
      delete (URL as unknown as Record<string, unknown>).createObjectURL;
    }
    if (originalRevokeObjectURL) {
      Object.defineProperty(URL, "revokeObjectURL", originalRevokeObjectURL);
    } else {
      delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
    }
    localStorage.clear();
    clearWebConnection();
  });

  it("migrates legacy spherse:settings locale to spherse:prefs and saves prefs safely", async () => {
    localStorage.setItem("spherse:settings", JSON.stringify({ locale: "en" }));
    const bridge = createWebHostBridge();

    expect(await bridge.prefs.getPrefs()).toEqual({ locale: "en", tabsEnabled: true });
    expect(localStorage.getItem("spherse:settings")).toBeNull();
    expect(JSON.parse(localStorage.getItem("spherse:prefs") ?? "{}")).toEqual({ locale: "en" });

    expect(await bridge.prefs.savePrefs({ locale: "zh-TW", tabsEnabled: false })).toBe(true);
    expect(await bridge.prefs.getPrefs()).toEqual({ locale: "zh-TW", tabsEnabled: false });

    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(await bridge.prefs.savePrefs({ locale: "zh-CN", tabsEnabled: true })).toBe(false);
  });

  it("enforces protocol allowlist in openExternal", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    const bridge = createWebHostBridge();

    await bridge.openExternal("https://example.com");
    await bridge.openExternal("mailto:test@example.com");
    await bridge.openExternal("tel:+123456");
    await bridge.openExternal("javascript:alert(1)");
    await bridge.openExternal("data:text/html,hi");
    await bridge.openExternal("not-a-url");

    expect(openSpy).toHaveBeenCalledTimes(3);
    expect(openSpy).toHaveBeenNthCalledWith(1, "https://example.com", "_blank", "noopener,noreferrer");
  });

  it("defers URL.revokeObjectURL by 60s in saveBlob", async () => {
    vi.useFakeTimers();
    const createObjectURL = vi.fn(() => "blob:mock-url");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const bridge = createWebHostBridge();
    await bridge.saveBlob?.("report.txt", new Blob(["hello"], { type: "text/plain" }));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).not.toHaveBeenCalled();

    vi.advanceTimersByTime(59_999);
    expect(revokeObjectURL).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-url");
  });

  it("restores projects with partial /info failure fallback and returns empty for zero projects", async () => {
    persistWebConnection({ baseUrl: "https://server.example.com", token: "secret" });
    const bridge = createWebHostBridge();

    vi.mocked(fetch)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          { id: "p1", name: "Proj 1", lastOpened: "2026-01-01T00:00:00.000Z" },
          { id: "p2", name: "Proj 2" },
        ],
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: "p1",
          name: "Proj 1 Detailed",
          rootPath: "/data/p1",
          lastOpened: "2026-01-02T00:00:00.000Z",
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: "Internal Server Error",
        text: async () => "boom",
      } as Response);

    const restored = await bridge.project!.restoreProjects();
    expect(restored).toEqual([
      {
        id: "p1",
        path: "/data/p1",
        name: "Proj 1 Detailed",
        lastOpened: "2026-01-02T00:00:00.000Z",
      },
      {
        id: "p2",
        path: "",
        name: "Proj 2",
        lastOpened: new Date(0).toISOString(),
      },
    ]);

    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => [],
    } as Response);
    expect(await bridge.project!.restoreProjects()).toEqual([]);
  });

  it("surfaces HTTP error body hint and aborts on 10s timeout", async () => {
    persistWebConnection({ baseUrl: "https://server.example.com", token: "secret" });
    const bridge = createWebHostBridge();

    vi.mocked(fetch).mockResolvedValueOnce({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      text: async () => "invalid   token",
    } as Response);
    await expect(bridge.project!.restoreProjects()).rejects.toThrow(
      "/api/projects: 401 Unauthorized — invalid token",
    );

    vi.useFakeTimers();
    vi.mocked(fetch).mockImplementationOnce((_url, init) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    });
    const pending = bridge.project!.restoreProjects();
    const expectation = expect(pending).rejects.toThrow("/api/projects: request timed out (10s)");
    await vi.advanceTimersByTimeAsync(10_000);
    await expectation;
  });

  it("supports candidate bridge verification without mutating localStorage", async () => {
    persistWebConnection({ baseUrl: "https://old.example.com", token: "old-token" });
    const bridge = createWebHostBridge();
    const candidate = createCandidateWebHostBridge(bridge, {
      baseUrl: "https://new.example.com/",
      token: "new-token",
    });

    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => [],
    } as Response);

    expect(await candidate.getServerBaseUrl()).toBe("https://new.example.com");
    expect(await candidate.getServerAccessToken?.()).toBe("new-token");
    await candidate.project!.restoreProjects();

    const calledUrl = String(vi.mocked(fetch).mock.calls[0][0]);
    expect(calledUrl).toBe("https://new.example.com/api/projects?token=new-token");
    expect(readWebConnection()).toEqual({
      baseUrl: "https://old.example.com",
      token: "old-token",
    });
  });

  it("handles last active project and unsupported desktop stubs", async () => {
    const bridge = createWebHostBridge();
    expect(await bridge.getAppVersion()).toBe("0.1.2");
    expect(await bridge.project!.selectDirectory()).toBeNull();
    expect(await bridge.project!.selectSkillZip()).toBeNull();
    await expect(bridge.project!.openProject("/tmp")).rejects.toThrow("not supported on web");

    await bridge.project!.setLastActiveProject("p9");
    expect(await bridge.project!.getLastActiveProject()).toBe("p9");
  });
});
