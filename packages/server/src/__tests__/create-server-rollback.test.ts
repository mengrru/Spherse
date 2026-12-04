import { afterEach, describe, expect, it, vi } from "vitest";
import { createMultiProjectServer, type MultiProjectServer } from "../index.js";

const { routesBoom, hostDispose } = vi.hoisted(() => ({
  routesBoom: { enabled: false },
  hostDispose: vi.fn(),
}));

vi.mock("@spherse/core/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spherse/core/host")>();
  return {
    ...actual,
    createAgentHost: async (options?: Parameters<typeof actual.createAgentHost>[0]) => {
      const host = await actual.createAgentHost(options);
      return {
        ...host,
        dispose: async () => {
          hostDispose();
          await host.dispose();
        },
      };
    },
  };
});

vi.mock("../routes/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../routes/index.js")>();
  return {
    ...actual,
    registerAllRoutes: (...args: Parameters<typeof actual.registerAllRoutes>) => {
      if (routesBoom.enabled) throw new Error("route assembly boom");
      return actual.registerAllRoutes(...args);
    },
  };
});

describe("createMultiProjectServer startup rollback", () => {
  afterEach(() => {
    routesBoom.enabled = false;
    hostDispose.mockClear();
  });

  it("rejects with the assembly error and still disposes the agent host when assembly fails after the host exists", async () => {
    routesBoom.enabled = true;

    await expect(createMultiProjectServer({ port: 0 })).rejects.toThrow("route assembly boom");

    expect(hostDispose).toHaveBeenCalledTimes(1);
  });

  it("disposes the agent host when listening fails", async () => {
    await expect(createMultiProjectServer({ port: -1 })).rejects.toThrow();

    expect(hostDispose).toHaveBeenCalledTimes(1);
  });

  it("keeps the host alive on the success path and disposes it exactly once on close", async () => {
    let server: MultiProjectServer | undefined;
    try {
      server = await createMultiProjectServer({ port: 0 });
      expect(hostDispose).not.toHaveBeenCalled();
    } finally {
      await server?.close();
    }
    expect(hostDispose).toHaveBeenCalledTimes(1);
  });
});
