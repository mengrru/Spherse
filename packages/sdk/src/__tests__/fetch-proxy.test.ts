import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchMessage } from "./message-helper.js";

interface FetchPost {
  type: string;
  requestId: string;
  path: string;
  range: string | null;
}

describe("fetch-proxy", () => {
  let originalFetch: typeof window.fetch;
  let posted: FetchPost[];

  beforeEach(() => {
    vi.resetModules();
    originalFetch = window.fetch;
    posted = [];
    Object.defineProperty(window, "parent", {
      value: {
        postMessage: vi.fn((msg: FetchPost) => {
          posted.push(msg);
        }),
      },
      configurable: true,
    });
  });

  afterEach(() => {
    window.fetch = originalFetch;
    delete window.__SPHERSE_FETCH_PROXY__;
  });

  it("proxies relative GET fetch requests over postMessage when enabled", async () => {
    const nativeFetch = vi.fn();
    window.fetch = nativeFetch as unknown as typeof window.fetch;
    window.__SPHERSE_FETCH_PROXY__ = { baseDir: "cards/" };

    const { installFetchProxy } = await import("../runtime/fetch-proxy.js");
    installFetchProxy();

    const promise = window.fetch("./atlas.data.json");
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      type: "spherse:preview-fetch",
      path: "./atlas.data.json",
    });

    const bytes = new TextEncoder().encode('{"ok":true}').buffer;
    dispatchMessage(
      {
        type: "spherse:preview-fetch-response",
        requestId: posted[0].requestId,
        ok: true,
        status: 200,
        headers: { "Content-Type": "application/json" },
        body: new TextEncoder().encode('{"spoofed":true}').buffer,
      },
      {},
    );
    dispatchMessage({
      type: "spherse:preview-fetch-response",
      requestId: posted[0].requestId,
      ok: true,
      status: 200,
      headers: { "Content-Type": "application/json" },
      body: bytes,
    });

    const res = await promise;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(nativeFetch).not.toHaveBeenCalled();
  });

  it("handles 204/304 null-body statuses without throwing", async () => {
    window.fetch = vi.fn() as unknown as typeof window.fetch;
    window.__SPHERSE_FETCH_PROXY__ = { baseDir: "" };

    const { installFetchProxy } = await import("../runtime/fetch-proxy.js");
    installFetchProxy();

    const promise = window.fetch("./data.json");
    dispatchMessage({
      type: "spherse:preview-fetch-response",
      requestId: posted[0].requestId,
      ok: true,
      status: 304,
      headers: {},
      body: new ArrayBuffer(0),
    });

    const res = await promise;
    expect(res.status).toBe(304);
  });

  it("passes absolute URLs to native fetch", async () => {
    const nativeFetch = vi.fn().mockResolvedValue(new Response("ok"));
    window.fetch = nativeFetch as unknown as typeof window.fetch;
    window.__SPHERSE_FETCH_PROXY__ = { baseDir: "" };

    const { installFetchProxy } = await import("../runtime/fetch-proxy.js");
    installFetchProxy();

    await window.fetch("https://example.com/api");
    expect(nativeFetch).toHaveBeenCalledOnce();
    expect(posted).toHaveLength(0);
  });
});
