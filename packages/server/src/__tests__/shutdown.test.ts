import { describe, expect, it, vi } from "vitest";
import {
  closeMultiProjectServer,
  rollbackServerStartup,
  serverCloseBudgetMs,
  DEFAULT_SERVER_CLOSE_STAGE_TIMEOUT_MS,
} from "../shutdown.js";

function createDeps() {
  const order: string[] = [];
  const hubClose = vi.fn(() => {
    order.push("hub");
  });
  const registryRemoveAll = vi.fn(async () => {
    order.push("registry");
  });
  const fastifyClose = vi.fn(async () => {
    order.push("fastify");
  });
  const hostDispose = vi.fn(async () => {
    order.push("host");
  });
  const logger = { warn: vi.fn(), error: vi.fn() };
  const deps = {
    hub: { close: hubClose },
    registry: { removeAll: registryRemoveAll },
    fastify: { close: fastifyClose },
    logger,
    host: { dispose: hostDispose },
  };
  return { deps, hubClose, registryRemoveAll, fastifyClose, hostDispose, logger, order };
}

describe("closeMultiProjectServer", () => {
  it("closes the hub, then the registry, then fastify, then disposes the host", async () => {
    const { deps, order } = createDeps();

    await closeMultiProjectServer(deps as never, { onStageOutcome: () => {} });

    expect(order).toEqual(["hub", "registry", "fastify", "host"]);
  });

  it("keeps going when the hub close throws", async () => {
    const { deps, order, logger } = createDeps();
    deps.hub.close.mockImplementation(() => {
      throw new Error("hub boom");
    });

    await closeMultiProjectServer(deps as never, { onStageOutcome: () => {} });

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      "chat hub close failed",
    );
    expect(order).toEqual(["registry", "fastify", "host"]);
  });

  it("reports a rejected stage and still closes fastify and the host", async () => {
    const { deps, fastifyClose, hostDispose } = createDeps();
    deps.registry.removeAll.mockRejectedValue(new Error("registry boom"));
    const outcomes: string[] = [];

    await closeMultiProjectServer(deps as never, {
      onStageOutcome: (stage, outcome, detail) => {
        outcomes.push(`${stage}:${outcome}:${(detail as Error).message}`);
      },
    });

    expect(outcomes).toEqual(["registry.removeAll:error:registry boom"]);
    expect(fastifyClose).toHaveBeenCalledTimes(1);
    expect(hostDispose).toHaveBeenCalledTimes(1);
  });

  it("reports a rejected host dispose", async () => {
    const { deps, hostDispose } = createDeps();
    hostDispose.mockRejectedValue(new Error("host boom"));
    const outcomes: string[] = [];

    await closeMultiProjectServer(deps as never, {
      onStageOutcome: (stage, outcome, detail) => {
        outcomes.push(`${stage}:${outcome}:${(detail as Error).message}`);
      },
    });

    expect(outcomes).toEqual(["host.dispose:error:host boom"]);
  });

  it("times out a hanging stage and continues with the next ones", async () => {
    vi.useFakeTimers();
    try {
      const { deps, fastifyClose, hostDispose } = createDeps();
      deps.registry.removeAll.mockImplementation(() => new Promise(() => {}));
      const outcomes: string[] = [];

      const closePromise = closeMultiProjectServer(deps as never, {
        stageTimeoutMs: 50,
        onStageOutcome: (stage, outcome) => {
          outcomes.push(`${stage}:${outcome}`);
        },
      });
      await vi.advanceTimersByTimeAsync(50);
      await closePromise;

      expect(outcomes).toEqual(["registry.removeAll:timeout"]);
      expect(fastifyClose).toHaveBeenCalledTimes(1);
      expect(hostDispose).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the 10s default stage timeout when none is provided", async () => {
    vi.useFakeTimers();
    try {
      const { deps, fastifyClose } = createDeps();
      deps.registry.removeAll.mockImplementation(() => new Promise(() => {}));
      const outcomes: string[] = [];

      const closePromise = closeMultiProjectServer(deps as never, {
        onStageOutcome: (stage, outcome) => {
          outcomes.push(`${stage}:${outcome}`);
        },
      });
      await vi.advanceTimersByTimeAsync(9_999);
      expect(outcomes).toEqual([]);

      await vi.advanceTimersByTimeAsync(1);
      await closePromise;

      expect(outcomes).toEqual(["registry.removeAll:timeout"]);
      expect(fastifyClose).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to the server logger when no outcome callback is provided", async () => {
    const { deps, logger } = createDeps();
    deps.fastify.close.mockRejectedValue(new Error("fastify boom"));

    await closeMultiProjectServer(deps as never);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: "fastify.close",
        outcome: "error",
        err: expect.any(Error),
      }),
      "server close stage did not complete",
    );
  });
});

function createRollbackDeps() {
  const order: string[] = [];
  const hostDispose = vi.fn(async () => {
    order.push("host");
  });
  const hubClose = vi.fn(() => {
    order.push("hub");
  });
  const fastifyClose = vi.fn(async () => {
    order.push("fastify");
  });
  const logger = { warn: vi.fn(), error: vi.fn() };
  const deps = {
    fastify: { close: fastifyClose },
    chatHub: { close: hubClose },
    agentHost: { dispose: hostDispose },
    logger,
  };
  return { deps, order, hostDispose, hubClose, fastifyClose, logger };
}

describe("rollbackServerStartup", () => {
  it("disposes the host, closes the hub and closes fastify when startup failed after the host existed", async () => {
    const { deps, order } = createRollbackDeps();

    await rollbackServerStartup(deps as never);

    expect(order).toEqual(["host", "hub", "fastify"]);
  });

  it("skips the host when startup failed before it was created", async () => {
    const { deps, order, hostDispose } = createRollbackDeps();

    await rollbackServerStartup({ ...deps, agentHost: undefined } as never);

    expect(hostDispose).not.toHaveBeenCalled();
    expect(order).toEqual(["hub", "fastify"]);
  });

  it("keeps rolling back and reports a failing step", async () => {
    const { deps, order, logger, hubClose } = createRollbackDeps();
    hubClose.mockImplementation(() => {
      throw new Error("hub boom");
    });

    await rollbackServerStartup(deps as never);

    expect(order).toEqual(["host", "fastify"]);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ step: "chatHub.close", err: expect.any(Error) }),
      "server startup rollback step failed",
    );
  });
});

describe("serverCloseBudgetMs", () => {
  it("covers every staged close step at the given stage timeout", () => {
    expect(serverCloseBudgetMs(10_000)).toBe(30_000);
    expect(serverCloseBudgetMs()).toBe(serverCloseBudgetMs(DEFAULT_SERVER_CLOSE_STAGE_TIMEOUT_MS));
  });

  it("matches the number of stages closeMultiProjectServer actually runs", async () => {
    vi.useFakeTimers();
    try {
      const { deps } = createDeps();
      deps.registry.removeAll.mockImplementation(() => new Promise<void>(() => {}));
      deps.fastify.close.mockImplementation(() => new Promise<void>(() => {}));
      deps.host.dispose.mockImplementation(() => new Promise<void>(() => {}));
      const outcomes: string[] = [];
      const stageTimeoutMs = 50;

      const closePromise = closeMultiProjectServer(deps as never, {
        stageTimeoutMs,
        onStageOutcome: (stage, outcome) => {
          outcomes.push(`${stage}:${outcome}`);
        },
      });
      await vi.advanceTimersByTimeAsync(serverCloseBudgetMs(stageTimeoutMs) - 1);
      expect(outcomes).toEqual(["registry.removeAll:timeout", "fastify.close:timeout"]);

      await vi.advanceTimersByTimeAsync(1);
      await closePromise;
      expect(outcomes).toEqual([
        "registry.removeAll:timeout",
        "fastify.close:timeout",
        "host.dispose:timeout",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
