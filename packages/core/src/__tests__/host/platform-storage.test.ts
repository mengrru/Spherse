import { describe, expect, it } from "vitest";
import { Context, FIBER_STATE_CODE } from "../../cordis.js";
import {
  createStoragePlugin,
  isStoragePlugin,
  PLATFORM_SERVICES,
  PlatformStorageComponent,
} from "../../host/platform-storage.js";
import type { ProjectStorageOptions } from "../../store/storage-port.js";

describe("PlatformStorageComponent", () => {
  const fsPort = { marker: "fs" };
  const sessionStoreFactory = () => ({ marker: "sessionStore" });
  const memoryStoreFactory = () => ({ marker: "memoryStore" });
  const storage = { fsPort, sessionStoreFactory, memoryStoreFactory } as unknown as ProjectStorageOptions;

  it("provides fs, sessionStore and memoryStore to components that inject them", async () => {
    const app = new Context();
    await app.use(PlatformStorageComponent, storage);
    const seen: Record<string, unknown> = {};

    const reader = await app.use({
      name: "storage-reader",
      inject: ["fs", "sessionStore", "memoryStore"],
      apply(ctx: Context) {
        seen.fs = ctx.fs;
        seen.sessionStore = ctx.sessionStore;
        seen.memoryStore = ctx.memoryStore;
      },
    });

    expect(reader.state).toBe(FIBER_STATE_CODE.ACTIVE);
    expect(seen.fs).toBe(fsPort);
    expect(seen.sessionStore).toBe(sessionStoreFactory);
    expect(seen.memoryStore).toBe(memoryStoreFactory);
  });

  it("lists the service names a project scope isolates, and an isolated scope no longer sees them", async () => {
    const app = new Context();
    const platform = await app.use(PlatformStorageComponent, storage);
    const scoped = PLATFORM_SERVICES.reduce((ctx, name) => ctx.isolate(name), platform.ctx);
    const reader = { name: "storage-reader", inject: [...PLATFORM_SERVICES], apply() {} };

    const visible = platform.ctx.use(reader);
    const hidden = scoped.use(reader);
    await visible;

    expect(PLATFORM_SERVICES).toEqual(["fs", "sessionStore", "memoryStore"]);
    expect(visible.state).toBe(FIBER_STATE_CODE.ACTIVE);
    expect(hidden.state).toBe(FIBER_STATE_CODE.PENDING);
  });

  it("mounts storage via createStoragePlugin without nested child fibers", async () => {
    const app = new Context();
    const plugin = createStoragePlugin(storage);
    expect(isStoragePlugin(plugin)).toBe(true);
    expect(isStoragePlugin(storage)).toBe(false);

    const fiber = await app.use(plugin);
    expect(fiber.state).toBe(FIBER_STATE_CODE.ACTIVE);

    const seen: Record<string, unknown> = {};
    const reader = await app.use({
      name: "plugin-storage-reader",
      inject: ["fs", "sessionStore", "memoryStore"],
      apply(ctx: Context) {
        seen.fs = ctx.fs;
        seen.sessionStore = ctx.sessionStore;
        seen.memoryStore = ctx.memoryStore;
      },
    });
    expect(reader.state).toBe(FIBER_STATE_CODE.ACTIVE);
    expect(seen.fs).toBe(fsPort);
    expect(seen.sessionStore).toBe(sessionStoreFactory);
    expect(seen.memoryStore).toBe(memoryStoreFactory);
  });
});
