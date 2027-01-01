// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

const SW_HANDLER_PATH = resolve(import.meta.dirname, "../../public/sw-update-handler.js");
const SW_HANDLER_SOURCE = readFileSync(SW_HANDLER_PATH, "utf-8");

interface SwMessageEvent {
  data?: { type?: string };
  ports?: Array<{ postMessage: (msg: unknown) => void }>;
  waitUntil: (promise: Promise<unknown>) => void;
}

function loadSwHandler(opts: { scope: string; cacheNames: string[] }) {
  let messageListener: ((event: SwMessageEvent) => void) | undefined;
  const deletedCaches: string[] = [];
  const skipWaiting = vi.fn(async () => {});

  const selfMock = {
    registration: { scope: opts.scope },
    skipWaiting,
    addEventListener: vi.fn((type: string, cb: (event: SwMessageEvent) => void) => {
      if (type === "message") messageListener = cb;
    }),
  };

  const cachesMock = {
    keys: vi.fn(async () => [...opts.cacheNames]),
    delete: vi.fn(async (name: string) => {
      deletedCaches.push(name);
      return true;
    }),
  };

  const context = vm.createContext({
    self: selfMock,
    caches: cachesMock,
    Promise,
  });
  vm.runInContext(SW_HANDLER_SOURCE, context, { filename: "sw-update-handler.js" });

  return {
    selfMock,
    cachesMock,
    deletedCaches,
    skipWaiting,
    dispatch(event: Omit<SwMessageEvent, "waitUntil">) {
      const waited: Promise<unknown>[] = [];
      messageListener?.({
        ...event,
        waitUntil: (p) => {
          waited.push(p);
        },
      });
      return waited;
    },
  };
}

describe("sw-update-handler.js", () => {
  it("ignores messages with non-matching type", () => {
    const sw = loadSwHandler({
      scope: "https://spherse.mengru.work/web/",
      cacheNames: ["workbox-precache-v2-https://spherse.mengru.work/web/"],
    });

    const waited = sw.dispatch({ data: { type: "OTHER_EVENT" }, ports: [] });
    expect(waited).toHaveLength(0);
    expect(sw.cachesMock.keys).not.toHaveBeenCalled();
    expect(sw.skipWaiting).not.toHaveBeenCalled();
  });

  it("clears only workbox caches matching the current scope, calls skipWaiting, and replies ok", async () => {
    const scope = "https://spherse.mengru.work/web/";
    const sw = loadSwHandler({
      scope,
      cacheNames: [
        "workbox-precache-v2-https://spherse.mengru.work/web/",
        "workbox-runtime-https://spherse.mengru.work/web/",
        "workbox-precache-v2-https://spherse.mengru.work/dev/web/",
        "custom-cache-https://spherse.mengru.work/web/",
      ],
    });
    const postMessage = vi.fn();

    const waited = sw.dispatch({
      data: { type: "SPHERSE_CLEAR_STATIC_CACHE" },
      ports: [{ postMessage }],
    });
    expect(waited).toHaveLength(1);
    await Promise.all(waited);

    expect(sw.deletedCaches).toEqual([
      "workbox-precache-v2-https://spherse.mengru.work/web/",
      "workbox-runtime-https://spherse.mengru.work/web/",
    ]);
    expect(sw.skipWaiting).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({ ok: true });
  });

  it("handles missing or empty message ports without throwing", async () => {
    const sw = loadSwHandler({
      scope: "https://web-dev.spherse.app/",
      cacheNames: [
        "workbox-precache-v2-https://web-dev.spherse.app/",
        "workbox-runtime-https://web-dev.spherse.app/",
        "custom-cache-https://web-dev.spherse.app/",
      ],
    });

    const waited = sw.dispatch({
      data: { type: "SPHERSE_CLEAR_STATIC_CACHE" },
    });
    expect(waited).toHaveLength(1);
    await expect(Promise.all(waited)).resolves.toBeDefined();
    expect(sw.deletedCaches).toEqual([
      "workbox-precache-v2-https://web-dev.spherse.app/",
      "workbox-runtime-https://web-dev.spherse.app/",
    ]);
    expect(sw.skipWaiting).toHaveBeenCalledTimes(1);
  });
});
