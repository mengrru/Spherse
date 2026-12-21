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
    const channelRef: { onMessage: ((event: MessageEvent) => void) | null } = { onMessage: null };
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
            return channelRef.onMessage;
          },
          set onmessage(fn) {
            channelRef.onMessage = fn;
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

    channelRef.onMessage?.(new MessageEvent("message", { data: { type: "sync" } }));
    await new Promise((r) => setTimeout(r, 10));
    expect(posted).toEqual([{ type: "sync" }, { type: "sync" }]);
  });

  it("maps non-2xx, invalid payload, and network errors accurately while keeping silent refresh non-destructive", async () => {
    let mode: "ok" | "bad-json" | "503" | "throw" = "ok";
    const channelRef: { onMessage: ((event: MessageEvent) => void) | null } = { onMessage: null };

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
          return channelRef.onMessage;
        },
        set onmessage(fn) {
          channelRef.onMessage = fn;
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
    channelRef.onMessage?.(new MessageEvent("message", { data: { type: "sync" } }));
    await new Promise((r) => setTimeout(r, 10));
    expect((await api.getAuthState()).status).toBe("signed-in");

    expect(await api.refreshAuthState()).toEqual({ status: "error", code: "network" });

    mode = "503";
    expect(await api.getAuthState()).toEqual({ status: "error", code: "server" });

    mode = "bad-json";
    expect(await api.refreshAuthState()).toEqual({ status: "error", code: "invalid_response" });
  });

  it("upgrades in-flight silent refresh to non-silent when refreshAuthState joins", async () => {
    const channelRef: { onMessage: ((event: MessageEvent) => void) | null } = { onMessage: null };
    const inFlightRef: { reject: ((err: unknown) => void) | null } = { reject: null };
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
          return channelRef.onMessage;
        },
        set onmessage(fn) {
          channelRef.onMessage = fn;
        },
      }),
      fetchImpl: vi.fn(async (input) => {
        if (String(input).endsWith("/v1/credits/balance")) {
          return jsonResponse({
            balanceMicro: 100_000_000,
            reservedMicro: 0,
            initialGrantMicro: 100_000_000,
            scale: 1_000_000,
            currency: "credits",
          });
        }
        callCount += 1;
        if (callCount === 1) {
          return jsonResponse({
            authenticated: true,
            user: { id: "u-1", email: null, displayName: null, avatarUrl: null, provider: "github" },
          });
        }
        return new Promise<Response>((_, reject) => {
          inFlightRef.reject = reject;
        });
      }),
    })!;

    expect((await api.getAuthState()).status).toBe("signed-in");

    channelRef.onMessage?.(new MessageEvent("message", { data: { type: "sync" } }));
    const explicit = api.refreshAuthState();
    inFlightRef.reject?.(new TypeError("offline"));

    expect(await explicit).toEqual({ status: "error", code: "network" });
  });

  it("awaits onSyncAuthToRuntime before notifying auth listeners, fetches credits, and skips sync on error", async () => {
    const order: string[] = [];
    const synced: boolean[] = [];
    let authMode: "signed-in" | "error" = "signed-in";

    const api = createBrowserAuthApi({
      apiBaseUrl: "https://api-dev.spherse.mengru.work",
      baseUrl: "/",
      location: { origin: "https://spherse.mengru.work", pathname: "/", search: "", hash: "#/" },
      replaceUrl: vi.fn(),
      navigate: vi.fn(),
      onSyncAuthToRuntime: async (authenticated) => {
        await new Promise((r) => setTimeout(r, 5));
        synced.push(authenticated);
        order.push(`sync:${authenticated}`);
      },
      fetchImpl: vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith("/v1/auth/me")) {
          if (authMode === "error") throw new TypeError("offline");
          return jsonResponse({
            authenticated: true,
            user: { id: "u-1", email: null, displayName: "Ada", avatarUrl: null, provider: "github" },
          });
        }
        if (url.endsWith("/v1/credits/balance")) {
          return jsonResponse({
            balanceMicro: 99_500_000,
            reservedMicro: 0,
            initialGrantMicro: 100_000_000,
            scale: 1_000_000,
            currency: "credits",
          });
        }
        if (url.endsWith("/v1/auth/logout")) {
          return new Response(null, { status: 204 });
        }
        return new Response(null, { status: 404 });
      }),
    })!;

    api.onAuthStateChange((state) => {
      order.push(`emit:${state.status}`);
    });

    await api.getAuthState();
    expect(order).toEqual(["sync:true", "emit:signed-in"]);
    expect(synced).toEqual([true]);

    const credits = await api.refreshCredits!();
    expect(credits).toEqual({
      status: "loaded",
      balance: {
        balanceMicro: 99_500_000,
        reservedMicro: 0,
        initialGrantMicro: 100_000_000,
        scale: 1_000_000,
        currency: "credits",
      },
    });

    authMode = "error";
    await api.refreshAuthState();
    expect(synced).toEqual([true]);

    await api.signOut();
    expect(synced).toEqual([true, false]);
    expect(api.getCreditsState!()).toEqual({ status: "idle" });
  });

  it("re-syncs auth to runtime and notifies listeners when worker reopens", async () => {
    const reopenListeners = new Set<() => void>();
    const unsubscribeReopen = vi.fn();
    const synced: boolean[] = [];
    const emitted: string[] = [];

    const api = createBrowserAuthApi({
      apiBaseUrl: "https://api-dev.spherse.mengru.work",
      baseUrl: "/",
      location: { origin: "https://spherse.mengru.work", pathname: "/", search: "", hash: "#/" },
      replaceUrl: vi.fn(),
      navigate: vi.fn(),
      onSyncAuthToRuntime: async (authenticated) => {
        synced.push(authenticated);
      },
      onRuntimeReopen: (listener) => {
        reopenListeners.add(listener);
        return () => {
          reopenListeners.delete(listener);
          unsubscribeReopen();
        };
      },
      fetchImpl: vi.fn(async (input) => {
        if (String(input).endsWith("/v1/credits/balance")) {
          return jsonResponse({
            balanceMicro: 100_000_000,
            reservedMicro: 0,
            initialGrantMicro: 100_000_000,
            scale: 1_000_000,
            currency: "credits",
          });
        }
        return jsonResponse({
          authenticated: true,
          user: { id: "u-1", email: null, displayName: "Ada", avatarUrl: null, provider: "github" },
        });
      }),
    })!;

    api.onAuthStateChange((state) => {
      emitted.push(state.status);
    });

    await api.getAuthState();
    expect(synced).toEqual([true]);
    expect(emitted).toEqual(["signed-in"]);

    for (const listener of reopenListeners) listener();
    await new Promise((r) => setTimeout(r, 10));
    expect(synced).toEqual([true, true]);
    expect(emitted).toEqual(["signed-in", "signed-in"]);

    api.dispose?.();
    expect(unsubscribeReopen).toHaveBeenCalledTimes(1);
  });

  it("never syncs stale signed-in state into a reopened worker during concurrent signOut", async () => {
    const reopenListeners = new Set<() => void>();
    const synced: boolean[] = [];
    const rejectors: Array<(err: Error) => void> = [];
    let syncCall = 0;

    const api = createBrowserAuthApi({
      apiBaseUrl: "https://api-dev.spherse.mengru.work",
      baseUrl: "/",
      location: { origin: "https://spherse.mengru.work", pathname: "/", search: "", hash: "#/" },
      replaceUrl: vi.fn(),
      navigate: vi.fn(),
      onSyncAuthToRuntime: async (authenticated) => {
        syncCall += 1;
        synced.push(authenticated);
        if (syncCall === 2) {
          await new Promise<void>((_, reject) => {
            rejectors.push(reject);
          });
        }
      },
      onRuntimeReopen: (listener) => {
        reopenListeners.add(listener);
        return () => {
          reopenListeners.delete(listener);
        };
      },
      fetchImpl: vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith("/v1/auth/me")) {
          return jsonResponse({
            authenticated: true,
            user: { id: "u-1", email: null, displayName: "Ada", avatarUrl: null, provider: "github" },
          });
        }
        if (url.endsWith("/v1/auth/logout")) {
          return new Response(null, { status: 204 });
        }
        return jsonResponse({
          balanceMicro: 100_000_000,
          reservedMicro: 0,
          initialGrantMicro: 100_000_000,
          scale: 1_000_000,
          currency: "credits",
        });
      }),
    })!;

    await api.getAuthState();
    expect(synced).toEqual([true]);

    const signOutPromise = api.signOut();
    await new Promise((r) => setTimeout(r, 10));
    for (const listener of reopenListeners) listener();
    rejectors[0]?.(new Error("old worker closed"));
    await signOutPromise;

    expect(synced).toEqual([true, false, false]);
    expect(await api.getAuthState()).toEqual({ status: "signed-out" });
  });

  it("retries failed runtime sync when visibilitychange returns within the 30s auth cooldown", async () => {
    let nowMs = 1_000;
    let failNextSync = true;
    const synced: boolean[] = [];
    const emitted: string[] = [];
    const docListeners = new Set<() => void>();
    const prevDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        visibilityState: "visible",
        addEventListener: (_type: string, fn: () => void) => docListeners.add(fn),
        removeEventListener: (_type: string, fn: () => void) => docListeners.delete(fn),
      },
    });

    try {
      const api = createBrowserAuthApi({
        apiBaseUrl: "https://api-dev.spherse.mengru.work",
        baseUrl: "/",
        location: { origin: "https://spherse.mengru.work", pathname: "/", search: "", hash: "#/" },
        replaceUrl: vi.fn(),
        navigate: vi.fn(),
        now: () => nowMs,
        onSyncAuthToRuntime: async (authenticated) => {
          synced.push(authenticated);
          if (failNextSync) {
            failNextSync = false;
            throw new Error("worker restarting");
          }
        },
        fetchImpl: vi.fn(async (input) => {
          if (String(input).endsWith("/v1/auth/me")) {
            return jsonResponse({
              authenticated: true,
              user: { id: "u-1", email: null, displayName: "Ada", avatarUrl: null, provider: "github" },
            });
          }
          return jsonResponse({
            balanceMicro: 100_000_000,
            reservedMicro: 0,
            initialGrantMicro: 100_000_000,
            scale: 1_000_000,
            currency: "credits",
          });
        }),
      })!;

      api.onAuthStateChange((state) => emitted.push(state.status));
      await api.getAuthState();
      expect(synced).toEqual([true]);
      expect(emitted).toEqual(["signed-in"]);

      nowMs += 2_000;
      for (const fn of docListeners) fn();
      await new Promise((r) => setTimeout(r, 10));
      expect(synced).toEqual([true, true]);
      expect(emitted).toEqual(["signed-in", "signed-in"]);

      api.dispose?.();
      expect(docListeners.size).toBe(0);
    } finally {
      if (prevDocument) {
        Object.defineProperty(globalThis, "document", prevDocument);
      } else {
        delete (globalThis as { document?: unknown }).document;
      }
    }
  });

  it("discards stale in-flight fetchAuthState responses superseded by signOut", async () => {
    const synced: boolean[] = [];
    let resolveSlowMe!: (res: Response) => void;
    let meCalls = 0;

    const api = createBrowserAuthApi({
      apiBaseUrl: "https://api-dev.spherse.mengru.work",
      baseUrl: "/",
      location: { origin: "https://spherse.mengru.work", pathname: "/", search: "", hash: "#/" },
      replaceUrl: vi.fn(),
      navigate: vi.fn(),
      onSyncAuthToRuntime: async (authenticated) => {
        synced.push(authenticated);
      },
      fetchImpl: vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith("/v1/auth/me")) {
          meCalls += 1;
          if (meCalls === 1) {
            return jsonResponse({
              authenticated: true,
              user: { id: "u-1", email: null, displayName: "Ada", avatarUrl: null, provider: "github" },
            });
          }
          return new Promise<Response>((resolve) => {
            resolveSlowMe = resolve;
          });
        }
        if (url.endsWith("/v1/auth/logout")) {
          return new Response(null, { status: 204 });
        }
        return jsonResponse({
          balanceMicro: 100_000_000,
          reservedMicro: 0,
          initialGrantMicro: 100_000_000,
          scale: 1_000_000,
          currency: "credits",
        });
      }),
    })!;

    await api.getAuthState();
    const staleRefresh = api.refreshAuthState();
    await api.signOut();
    resolveSlowMe(
      jsonResponse({
        authenticated: true,
        user: { id: "u-1", email: null, displayName: "Ada", avatarUrl: null, provider: "github" },
      }),
    );
    await staleRefresh;

    expect(await api.getAuthState()).toEqual({ status: "signed-out" });
    expect(synced).toEqual([true, false]);
  });

  it("retries failed runtime sync on non-persisted pageshow after pagehide and removes window listeners on dispose", async () => {
    let nowMs = 1_000;
    let failNextSync = true;
    const synced: boolean[] = [];
    const emitted: string[] = [];
    const winListeners = new Map<string, Set<(ev: unknown) => void>>();
    const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        addEventListener: (type: string, fn: (ev: unknown) => void) => {
          let set = winListeners.get(type);
          if (!set) {
            set = new Set();
            winListeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener: (type: string, fn: (ev: unknown) => void) => {
          winListeners.get(type)?.delete(fn);
        },
      },
    });

    try {
      const api = createBrowserAuthApi({
        apiBaseUrl: "https://api-dev.spherse.mengru.work",
        baseUrl: "/",
        location: { origin: "https://spherse.mengru.work", pathname: "/", search: "", hash: "#/" },
        replaceUrl: vi.fn(),
        navigate: vi.fn(),
        now: () => nowMs,
        onSyncAuthToRuntime: async (authenticated) => {
          synced.push(authenticated);
          if (failNextSync) {
            failNextSync = false;
            throw new Error("worker suspended");
          }
        },
        fetchImpl: vi.fn(async (input) => {
          if (String(input).endsWith("/v1/auth/me")) {
            return jsonResponse({
              authenticated: true,
              user: { id: "u-1", email: null, displayName: "Ada", avatarUrl: null, provider: "github" },
            });
          }
          return jsonResponse({
            balanceMicro: 100_000_000,
            reservedMicro: 0,
            initialGrantMicro: 100_000_000,
            scale: 1_000_000,
            currency: "credits",
          });
        }),
      })!;

      api.onAuthStateChange((state) => emitted.push(state.status));
      await api.getAuthState();
      expect(synced).toEqual([true]);

      for (const fn of winListeners.get("pageshow") ?? []) fn({ persisted: false });
      await new Promise((r) => setTimeout(r, 10));
      expect(synced).toEqual([true]);

      nowMs += 2_000;
      for (const fn of winListeners.get("pagehide") ?? []) fn({ persisted: false });
      for (const fn of winListeners.get("pageshow") ?? []) fn({ persisted: false });
      await new Promise((r) => setTimeout(r, 10));
      expect(synced).toEqual([true, true]);
      expect(emitted).toEqual(["signed-in", "signed-in"]);

      api.dispose?.();
      expect(winListeners.get("pagehide")?.size ?? 0).toBe(0);
      expect(winListeners.get("pageshow")?.size ?? 0).toBe(0);
    } finally {
      if (prevWindow) {
        Object.defineProperty(globalThis, "window", prevWindow);
      } else {
        delete (globalThis as { window?: unknown }).window;
      }
    }
  });

  it("awaits onBeforeOAuthNavigate before navigating, still navigates on hook error, and cancels stale navigations on re-entry or dispose", async () => {
    let releaseHook!: () => void;
    const navigated: string[] = [];
    const onBeforeOAuthNavigate = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseHook = resolve;
        }),
    );

    const api = createBrowserAuthApi({
      apiBaseUrl: "https://api-dev.spherse.mengru.work",
      baseUrl: "/dev/browser/",
      location: {
        origin: "https://spherse.mengru.work",
        pathname: "/dev/browser/",
        search: "",
        hash: "#/project/p1",
      },
      replaceUrl: vi.fn(),
      fetchImpl: vi.fn(async () => jsonResponse({ authenticated: false })),
      navigate: (url) => navigated.push(url),
      onBeforeOAuthNavigate,
    })!;

    api.signInWithOAuth("github");
    expect(onBeforeOAuthNavigate).toHaveBeenCalledTimes(1);
    expect(navigated).toEqual([]);
    releaseHook();
    await vi.waitFor(() => expect(navigated).toHaveLength(1));

    const throwingNavigated: string[] = [];
    const apiThrow = createBrowserAuthApi({
      apiBaseUrl: "https://api-dev.spherse.mengru.work",
      baseUrl: "/dev/browser/",
      location: {
        origin: "https://spherse.mengru.work",
        pathname: "/dev/browser/",
        search: "",
        hash: "#/",
      },
      replaceUrl: vi.fn(),
      fetchImpl: vi.fn(async () => jsonResponse({ authenticated: false })),
      navigate: (url) => throwingNavigated.push(url),
      onBeforeOAuthNavigate: () => {
        throw new Error("sync failure");
      },
    })!;
    apiThrow.signInWithOAuth("github");
    await vi.waitFor(() => expect(throwingNavigated).toHaveLength(1));

    const rejectedNavigated: string[] = [];
    const apiReject = createBrowserAuthApi({
      apiBaseUrl: "https://api-dev.spherse.mengru.work",
      baseUrl: "/dev/browser/",
      location: {
        origin: "https://spherse.mengru.work",
        pathname: "/dev/browser/",
        search: "",
        hash: "#/",
      },
      replaceUrl: vi.fn(),
      fetchImpl: vi.fn(async () => jsonResponse({ authenticated: false })),
      navigate: (url) => rejectedNavigated.push(url),
      onBeforeOAuthNavigate: () => Promise.reject(new Error("async failure")),
    })!;
    apiReject.signInWithOAuth("github");
    await vi.waitFor(() => expect(rejectedNavigated).toHaveLength(1));

    const resolvers: Array<() => void> = [];
    const reentrantNavigated: string[] = [];
    const apiReentrant = createBrowserAuthApi({
      apiBaseUrl: "https://api-dev.spherse.mengru.work",
      baseUrl: "/dev/browser/",
      location: {
        origin: "https://spherse.mengru.work",
        pathname: "/dev/browser/",
        search: "",
        hash: "#/",
      },
      replaceUrl: vi.fn(),
      fetchImpl: vi.fn(async () => jsonResponse({ authenticated: false })),
      navigate: (url) => reentrantNavigated.push(url),
      onBeforeOAuthNavigate: () =>
        new Promise<void>((resolve) => {
          resolvers.push(resolve);
        }),
    })!;
    apiReentrant.signInWithOAuth("github");
    apiReentrant.signInWithOAuth("github");
    expect(resolvers).toHaveLength(2);
    resolvers[0]();
    await new Promise((r) => setTimeout(r, 10));
    expect(reentrantNavigated).toEqual([]);
    resolvers[1]();
    await vi.waitFor(() => expect(reentrantNavigated).toHaveLength(1));

    let releaseDisposed!: () => void;
    const disposedNavigated: string[] = [];
    const disposeHook = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseDisposed = resolve;
        }),
    );
    const apiDispose = createBrowserAuthApi({
      apiBaseUrl: "https://api-dev.spherse.mengru.work",
      baseUrl: "/dev/browser/",
      location: {
        origin: "https://spherse.mengru.work",
        pathname: "/dev/browser/",
        search: "",
        hash: "#/",
      },
      replaceUrl: vi.fn(),
      fetchImpl: vi.fn(async () => jsonResponse({ authenticated: false })),
      navigate: (url) => disposedNavigated.push(url),
      onBeforeOAuthNavigate: disposeHook,
    })!;
    apiDispose.signInWithOAuth("github");
    apiDispose.dispose?.();
    apiDispose.signInWithOAuth("github");
    expect(disposeHook).toHaveBeenCalledTimes(1);
    releaseDisposed();
    await new Promise((r) => setTimeout(r, 10));
    expect(disposedNavigated).toEqual([]);
  });
});

describe("resolveBrowserChannel", () => {
  it("classifies development mode and loopback hosts as local", () => {
    expect(resolveBrowserChannel({ mode: "development", hostname: "spherse.mengru.work", baseUrl: "/", buildEnv: "" })).toBe("local");
    expect(resolveBrowserChannel({ mode: "production", hostname: "localhost", baseUrl: "/", buildEnv: "" })).toBe("local");
    expect(resolveBrowserChannel({ mode: "production", hostname: "127.0.0.1", baseUrl: "/", buildEnv: "" })).toBe("local");
    expect(resolveBrowserChannel({ mode: "production", hostname: "[::1]", baseUrl: "/", buildEnv: "" })).toBe("local");
  });

  it("reads globalThis.location.hostname when window is undefined (DedicatedWorker)", () => {
    const prevLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
    Object.defineProperty(globalThis, "location", {
      value: { hostname: "localhost" },
      configurable: true,
    });
    try {
      expect(typeof (globalThis as { window?: unknown }).window).toBe("undefined");
      expect(resolveBrowserChannel({ mode: "production", baseUrl: "/", buildEnv: "" })).toBe("local");
    } finally {
      if (prevLocation) {
        Object.defineProperty(globalThis, "location", prevLocation);
      } else {
        delete (globalThis as { location?: unknown }).location;
      }
    }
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
