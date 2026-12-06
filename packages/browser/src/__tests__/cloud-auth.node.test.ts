import { describe, expect, it, vi } from "vitest";
import { createBrowserAuthApi } from "../auth/cloud-auth.js";
import { resolveBrowserChannel } from "../channel.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("createBrowserAuthApi", () => {
  it("returns undefined when apiBaseUrl is not configured", () => {
    expect(createBrowserAuthApi({ apiBaseUrl: "" })).toBeUndefined();
    expect(createBrowserAuthApi({ apiBaseUrl: "   " })).toBeUndefined();
  });

  it("strips auth callback query params during initialization while preserving hash and other query params", () => {
    const replaced: string[] = [];
    const api = createBrowserAuthApi({
      apiBaseUrl: "https://api-dev.spherse.mengru.work/",
      baseUrl: "/dev/browser/",
      location: {
        origin: "https://spherse.mengru.work",
        pathname: "/dev/browser/",
        search: "?foo=1&auth=signed_in",
        hash: "#/project/p1",
      },
      replaceUrl: (url) => replaced.push(url),
      fetchImpl: vi.fn(async () => jsonResponse({ authenticated: false })),
      navigate: vi.fn(),
    });

    expect(api).toBeDefined();
    expect(replaced).toEqual(["/dev/browser/?foo=1#/project/p1"]);
    expect(api!.consumeCallbackNotice()).toEqual({ kind: "signed-in" });
    expect(api!.consumeCallbackNotice()).toBeNull();
  });

  it("navigates to login endpoint with normalized baseUrl and current hash", () => {
    const navigated: string[] = [];
    const api = createBrowserAuthApi({
      apiBaseUrl: "https://api-dev.spherse.mengru.work/",
      baseUrl: "/dev/browser",
      location: {
        origin: "https://spherse.mengru.work",
        pathname: "/dev/browser/",
        search: "",
        hash: "#/project/abc",
      },
      replaceUrl: vi.fn(),
      fetchImpl: vi.fn(async () => jsonResponse({ authenticated: false })),
      navigate: (url) => navigated.push(url),
    })!;

    api.signInWithOAuth("github");
    expect(navigated).toEqual([
      "https://api-dev.spherse.mengru.work/v1/auth/login?provider=github&return_to=https%3A%2F%2Fspherse.mengru.work%2Fdev%2Fbrowser%2F%23%2Fproject%2Fabc",
    ]);

    const navigatedBadHash: string[] = [];
    const apiBadHash = createBrowserAuthApi({
      apiBaseUrl: "https://api-dev.spherse.mengru.work",
      baseUrl: "/dev/browser/",
      location: {
        origin: "https://spherse.mengru.work",
        pathname: "/dev/browser/",
        search: "",
        hash: "#non-router-anchor",
      },
      replaceUrl: vi.fn(),
      fetchImpl: vi.fn(async () => jsonResponse({ authenticated: false })),
      navigate: (url) => navigatedBadHash.push(url),
    })!;
    apiBadHash.signInWithOAuth("github");
    expect(navigatedBadHash).toEqual([
      "https://api-dev.spherse.mengru.work/v1/auth/login?provider=github&return_to=https%3A%2F%2Fspherse.mengru.work%2Fdev%2Fbrowser%2F",
    ]);
  });

  it("fetches /v1/auth/me with credentials include, validates contract, and handles signOut + BroadcastChannel", async () => {
    const posted: unknown[] = [];
    let onMessage: ((event: MessageEvent) => void) | null = null;
    const channelNames: string[] = [];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/auth/me")) {
        expect(init?.credentials).toBe("include");
        return jsonResponse({
          authenticated: true,
          user: {
            id: "u-1",
            email: null,
            displayName: "Alice",
            avatarUrl: null,
            provider: "github",
          },
        });
      }
      if (url.endsWith("/v1/auth/logout")) {
        expect(init?.method).toBe("POST");
        expect(init?.credentials).toBe("include");
        expect((init?.headers as Record<string, string>)["X-Spherse-Client"]).toBe("browser");
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 404 });
    });

    const api = createBrowserAuthApi({
      apiBaseUrl: "https://api-dev.spherse.mengru.work",
      baseUrl: "/dev/browser/",
      location: {
        origin: "https://spherse.mengru.work",
        pathname: "/dev/browser/",
        search: "?auth=signed_in",
        hash: "#/",
      },
      replaceUrl: vi.fn(),
      fetchImpl: fetchMock,
      navigate: vi.fn(),
      createChannel: (name) => {
        channelNames.push(name);
        return {
          postMessage: (msg) => posted.push(msg),
          close: vi.fn(),
          get onmessage() {
            return onMessage;
          },
          set onmessage(fn) {
            onMessage = fn;
          },
        };
      },
    })!;

    expect(channelNames).toEqual(["spherse:cloud-auth:dev-browser"]);

    const state = await api.getAuthState();
    expect(state).toEqual({
      status: "signed-in",
      user: {
        id: "u-1",
        email: null,
        displayName: "Alice",
        avatarUrl: null,
        provider: "github",
      },
    });
    expect(posted).toEqual([{ type: "sync" }]);

    await api.signOut();
    expect(await api.getAuthState()).toEqual({ status: "signed-out" });
    expect(posted).toEqual([{ type: "sync" }, { type: "sync" }]);

    onMessage?.(new MessageEvent("message", { data: { type: "sync" } }));
    await new Promise((r) => setTimeout(r, 10));
    expect(posted).toEqual([{ type: "sync" }, { type: "sync" }]);
  });

  it("maps non-2xx, invalid payload, and network errors accurately while keeping silent refresh non-destructive", async () => {
    let mode: "ok" | "bad-json" | "503" | "throw" = "ok";
    let onMessage: ((event: MessageEvent) => void) | null = null;

    const api = createBrowserAuthApi({
      apiBaseUrl: "https://api-dev.spherse.mengru.work",
      baseUrl: "/",
      location: {
        origin: "https://spherse.mengru.work",
        pathname: "/",
        search: "",
        hash: "#/",
      },
      replaceUrl: vi.fn(),
      navigate: vi.fn(),
      createChannel: () => ({
        postMessage: vi.fn(),
        close: vi.fn(),
        get onmessage() {
          return onMessage;
        },
        set onmessage(fn) {
          onMessage = fn;
        },
      }),
      fetchImpl: vi.fn(async () => {
        if (mode === "throw") throw new TypeError("offline");
        if (mode === "503") return jsonResponse({ error: { code: "down", message: "down" } }, 503);
        if (mode === "bad-json") return jsonResponse({ authenticated: true });
        return jsonResponse({
          authenticated: true,
          user: { id: "u-1", email: null, displayName: null, avatarUrl: null, provider: "github" },
        });
      }),
    })!;

    expect((await api.getAuthState()).status).toBe("signed-in");

    mode = "throw";
    onMessage?.(new MessageEvent("message", { data: { type: "sync" } }));
    await new Promise((r) => setTimeout(r, 10));
    expect((await api.getAuthState()).status).toBe("signed-in");

    expect(await api.refreshAuthState()).toEqual({ status: "error", code: "network" });

    mode = "503";
    expect(await api.getAuthState()).toEqual({ status: "error", code: "server" });

    mode = "bad-json";
    expect(await api.refreshAuthState()).toEqual({ status: "error", code: "invalid_response" });
  });

  it("upgrades in-flight silent refresh to non-silent when refreshAuthState joins", async () => {
    let onMessage: ((event: MessageEvent) => void) | null = null;
    let rejectInFlight: ((err: unknown) => void) | null = null;
    let callCount = 0;

    const api = createBrowserAuthApi({
      apiBaseUrl: "https://api-dev.spherse.mengru.work",
      baseUrl: "/",
      location: {
        origin: "https://spherse.mengru.work",
        pathname: "/",
        search: "",
        hash: "#/",
      },
      replaceUrl: vi.fn(),
      navigate: vi.fn(),
      createChannel: () => ({
        postMessage: vi.fn(),
        close: vi.fn(),
        get onmessage() {
          return onMessage;
        },
        set onmessage(fn) {
          onMessage = fn;
        },
      }),
      fetchImpl: vi.fn(async () => {
        callCount += 1;
        if (callCount === 1) {
          return jsonResponse({
            authenticated: true,
            user: { id: "u-1", email: null, displayName: null, avatarUrl: null, provider: "github" },
          });
        }
        return new Promise<Response>((_, reject) => {
          rejectInFlight = reject;
        });
      }),
    })!;

    expect((await api.getAuthState()).status).toBe("signed-in");

    onMessage?.(new MessageEvent("message", { data: { type: "sync" } }));
    const explicit = api.refreshAuthState();
    rejectInFlight?.(new TypeError("offline"));

    expect(await explicit).toEqual({ status: "error", code: "network" });
  });
});

describe("resolveBrowserChannel", () => {
  it("classifies development mode and loopback hosts as local", () => {
    expect(resolveBrowserChannel({ mode: "development", hostname: "spherse.mengru.work", baseUrl: "/", buildEnv: "" })).toBe("local");
    expect(resolveBrowserChannel({ mode: "production", hostname: "localhost", baseUrl: "/", buildEnv: "" })).toBe("local");
    expect(resolveBrowserChannel({ mode: "production", hostname: "127.0.0.1", baseUrl: "/", buildEnv: "" })).toBe("local");
    expect(resolveBrowserChannel({ mode: "production", hostname: "[::1]", baseUrl: "/", buildEnv: "" })).toBe("local");
  });

  it("classifies dev build env and /dev/ base path as dev", () => {
    expect(resolveBrowserChannel({ mode: "production", hostname: "spherse.mengru.work", baseUrl: "/browser/", buildEnv: "dev" })).toBe("dev");
    expect(resolveBrowserChannel({ mode: "production", hostname: "spherse.mengru.work", baseUrl: "/dev/browser/", buildEnv: "" })).toBe("dev");
  });

  it("defaults hosted non-dev deployments to prod", () => {
    expect(resolveBrowserChannel({ mode: "production", hostname: "spherse.mengru.work", baseUrl: "/browser/", buildEnv: "" })).toBe("prod");
    expect(resolveBrowserChannel({ mode: "production", hostname: "spherse.org", baseUrl: "/", buildEnv: "" })).toBe("prod");
  });
});
