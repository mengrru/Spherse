import { describe, expect, it } from "vitest";
import { Context, FIBER_STATE_CODE } from "../../cordis.js";
import { assertActive } from "../../utils/assert-active.js";

const notActive = (name: string, state: string, waiting?: string): string =>
  `component "${name}" is not ACTIVE after await (state=${state})${waiting ? `; it is waiting for injected services: ${waiting}` : ""}`;

describe("assertActive", () => {
  it("passes a fiber that reached ACTIVE", async () => {
    const ctx = new Context();
    const fiber = ctx.use({ name: "ready", apply() {} });
    await fiber;

    expect(fiber.state).toBe(FIBER_STATE_CODE.ACTIVE);
    expect(() => assertActive(fiber)).not.toThrow();
  });

  it("lists only the injected services that are not available, in declaration order", async () => {
    const ctx = new Context();
    await ctx.use({
      name: "provider",
      apply(provider: Context) {
        provider.provide("store", { ok: true });
      },
    });
    const pending = ctx.use({ name: "needs", inject: ["store", "ghost", "phantom"], apply() {} });
    await pending;

    expect(pending.state).toBe(FIBER_STATE_CODE.PENDING);
    expect(() => assertActive(pending)).toThrow(notActive("needs", "PENDING", "ghost, phantom"));
  });

  it("still waits for a service whose providing fiber has not become ACTIVE", async () => {
    const ctx = new Context();
    const reported: unknown[] = [];
    await ctx.use({
      name: "parent",
      async apply(parent: Context) {
        parent.provide("late", "value");
        const child = parent.use({ name: "child", inject: ["late"], apply() {} });
        await child;
        try {
          assertActive(child);
        } catch (err) {
          reported.push(err);
        }
      },
    });

    expect(reported).toEqual([new Error(notActive("child", "PENDING", "late"))]);
  });

  it("omits the waiting detail once the fiber left PENDING", async () => {
    const ctx = new Context();
    const failed = ctx.use({
      name: "boom",
      async apply() {
        throw new Error("boom");
      },
    });
    await Promise.resolve(failed).catch(() => undefined);
    const disposed = ctx.use({ name: "later", apply() {} });
    await disposed;
    await disposed.dispose();

    expect(failed.state).toBe(FIBER_STATE_CODE.FAILED);
    expect(disposed.state).toBe(FIBER_STATE_CODE.DISPOSED);
    expect(() => assertActive(failed)).toThrow(notActive("boom", "FAILED"));
    expect(() => assertActive(disposed)).toThrow(notActive("later", "DISPOSED"));
  });
});
