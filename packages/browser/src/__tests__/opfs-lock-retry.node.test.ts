import { describe, expect, it, vi } from "vitest";
import { isOpfsLockError, retryOnOpfsLock } from "../opfs-lock-retry.js";

describe("opfs-lock-retry", () => {
  it("recognizes NoModificationAllowedError across plain objects and DOMException", () => {
    expect(isOpfsLockError(new DOMException("locked", "NoModificationAllowedError"))).toBe(true);
    expect(isOpfsLockError({ name: "NoModificationAllowedError" })).toBe(true);
    expect(isOpfsLockError(new DOMException("missing", "NotFoundError"))).toBe(false);
    expect(isOpfsLockError(null)).toBe(false);
  });

  it("retries transient NoModificationAllowedError and resolves once unlocked", async () => {
    let attempts = 0;
    const result = await retryOnOpfsLock(async () => {
      attempts += 1;
      if (attempts < 3) {
        throw new DOMException("locked", "NoModificationAllowedError");
      }
      return "ok";
    }, [1, 1, 1]);
    expect(result).toBe("ok");
    expect(attempts).toBe(3);
  });

  it("rethrows non-lock errors immediately without retrying", async () => {
    const fn = vi.fn(async () => {
      throw new DOMException("missing", "NotFoundError");
    });
    await expect(retryOnOpfsLock(fn, [1, 1, 1])).rejects.toMatchObject({ name: "NotFoundError" });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("rethrows NoModificationAllowedError after exhausting retries", async () => {
    const fn = vi.fn(async () => {
      throw new DOMException("locked", "NoModificationAllowedError");
    });
    await expect(retryOnOpfsLock(fn, [1, 1])).rejects.toMatchObject({ name: "NoModificationAllowedError" });
    expect(fn).toHaveBeenCalledTimes(3);
  });
});
