import { describe, expect, it, vi } from "vitest";
import { isChunkLoadError, loadWithRetry } from "./lazy-with-retry";

describe("isChunkLoadError", () => {
  it("recognizes browser dynamic import failure messages", () => {
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://x/a.js"))).toBe(true);
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new TypeError("Load failed"))).toBe(true);
    expect(isChunkLoadError(new Error("error loading dynamically imported module"))).toBe(true);
    expect(isChunkLoadError(new Error("ChunkLoadError: Loading chunk 3 failed"))).toBe(true);
  });

  it("ignores non-chunk errors", () => {
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});

describe("loadWithRetry", () => {
  const noDelay = async () => {};

  it("retries once on transient chunk load error and resolves", async () => {
    let attempts = 0;
    const loader = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError("Failed to fetch dynamically imported module");
      return "ok";
    });
    const reload = vi.fn();
    const res = await loadWithRetry(loader, { delay: noDelay, reload, storage: null });
    expect(res).toBe("ok");
    expect(attempts).toBe(2);
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not retry non-chunk errors", async () => {
    const loader = vi.fn(async () => {
      throw new Error("syntax boom");
    });
    const reload = vi.fn();
    await expect(loadWithRetry(loader, { delay: noDelay, reload, storage: null })).rejects.toThrow("syntax boom");
    expect(loader).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads once when retry also fails with chunk error and respects cooldown", async () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    const reload = vi.fn();
    const failing = () => Promise.reject(new TypeError("Importing a module script failed."));

    const first = loadWithRetry(failing, { delay: noDelay, now: () => 100_000, storage, reload });
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(first).toBeInstanceOf(Promise);

    await expect(
      loadWithRetry(failing, { delay: noDelay, now: () => 105_000, storage, reload }),
    ).rejects.toThrow("Importing a module script failed.");
    expect(reload).toHaveBeenCalledTimes(1);

    const afterCooldown = loadWithRetry(failing, { delay: noDelay, now: () => 120_000, storage, reload });
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
    expect(afterCooldown).toBeInstanceOf(Promise);
  });

  it("skips reload when storage is unavailable or throws on setItem", async () => {
    const reload = vi.fn();
    const failing = () => Promise.reject(new TypeError("Failed to fetch dynamically imported module"));

    await expect(
      loadWithRetry(failing, { delay: noDelay, now: () => 100_000, storage: null, reload }),
    ).rejects.toThrow("Failed to fetch dynamically imported module");
    expect(reload).not.toHaveBeenCalled();

    const readOnlyStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    await expect(
      loadWithRetry(failing, { delay: noDelay, now: () => 100_000, storage: readOnlyStorage, reload }),
    ).rejects.toThrow("Failed to fetch dynamically imported module");
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not reload when retry fails with a non-chunk error", async () => {
    let attempts = 0;
    const loader = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError("Failed to fetch dynamically imported module");
      throw new SyntaxError("Unexpected token");
    });
    const reload = vi.fn();
    const storage = { getItem: () => null, setItem: vi.fn() };

    await expect(
      loadWithRetry(loader, { delay: noDelay, now: () => 100_000, storage, reload }),
    ).rejects.toThrow("Unexpected token");
    expect(attempts).toBe(2);
    expect(reload).not.toHaveBeenCalled();
  });
});
