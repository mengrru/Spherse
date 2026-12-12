import { describe, expect, it, vi } from "vitest";
import { Type } from "@sinclair/typebox";
import type { TSchema } from "@sinclair/typebox";
import { NotFoundError, ValidationError } from "@spherse/core";
import type { RpcResultFrame, RpcServerFrame } from "@spherse/contracts";
import {
  RpcAppError,
  RpcDispatcher,
  type RpcDispatcherOptions,
  type RpcHandlerEntry,
} from "../../host/index.js";

const sessionSchema = Type.Object({
  projectId: Type.String(),
  agentId: Type.String(),
  sessionId: Type.String(),
});

const triggerSchema = Type.Object({ projectId: Type.String(), agentId: Type.String() });
const projectInfoSchema = Type.Object({ projectId: Type.String() });
const looseSchema = Type.Object({}, { additionalProperties: true });
const emptySchema = Type.Object({});

const valid = { projectId: "p1", agentId: "a1", sessionId: "s1" };

function entry(params: TSchema, handler: (params: any, conn: any) => unknown): RpcHandlerEntry {
  return { params, handler };
}

interface FixtureOptions extends Partial<RpcDispatcherOptions> {
  projectTable?: Map<string, RpcHandlerEntry>;
}

function createFixture(overrides: FixtureOptions = {}) {
  const { projectTable, ...rest } = overrides;
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const projectHandler = vi.fn((params: unknown, conn: unknown) => ({ params, hasConn: typeof conn === "object" }));
  const appHandler = vi.fn(() => ({ serverVersion: "0.1.0" }));
  const table = projectTable ?? new Map([["sessions.get", entry(sessionSchema, projectHandler)]]);
  const resolveProject = vi.fn((projectId: string) => {
    if (projectId === "missing") throw new RpcAppError(100, "Unknown project");
    return projectId === "p1" ? { methods: table } : undefined;
  });
  const appMethods = new Map<string, RpcHandlerEntry>([
    ["connection.info", entry(emptySchema, appHandler)],
    ["connection.projectInfo", entry(projectInfoSchema, (params) => ({ id: params.projectId }))],
    ["app.fail", entry(emptySchema, () => {
      throw new Error("boom");
    })],
    ["app.conflict", entry(emptySchema, () => {
      throw new RpcAppError(102, "already running", { retry: false });
    })],
    ["app.notFound", entry(emptySchema, () => {
      throw new NotFoundError("Session not found");
    })],
    ["app.invalid", entry(emptySchema, () => {
      throw new ValidationError("bad input");
    })],
  ]);
  const projectMethods = new Map<string, { params: TSchema }>([
    ["sessions.get", { params: sessionSchema }],
    ["sessions.fail", { params: sessionSchema }],
    ["triggers.list", { params: triggerSchema }],
    ["probe.loose", { params: looseSchema }],
  ]);
  const options: RpcDispatcherOptions = { appMethods, projectMethods, resolveProject, logger, ...rest };
  const dispatcher = new RpcDispatcher(options);
  const frames: RpcServerFrame[] = [];
  const conn = { chatAttachment: () => undefined };
  const call = async (method: string, params?: unknown) => {
    frames.length = 0;
    await dispatcher.dispatchCall(
      { type: "call", id: 7, method, ...(params === undefined ? {} : { params: params as Record<string, unknown> }) },
      (frame) => frames.push(frame),
      conn,
    );
    return frames;
  };
  return { call, frames, logger, projectHandler, appHandler, resolveProject };
}

const single = (frames: RpcServerFrame[]): RpcResultFrame => {
  expect(frames).toHaveLength(1);
  return frames[0] as RpcResultFrame;
};

const failingProjectTable = (): Map<string, RpcHandlerEntry> =>
  new Map([
    ["sessions.get", entry(sessionSchema, (params) => ({ params }))],
    [
      "sessions.fail",
      entry(sessionSchema, () => {
        throw new Error("project handler exploded");
      }),
    ],
  ]);

describe("RpcDispatcher routing matrix", () => {
  const cases: Array<[string, string, Record<string, unknown> | undefined, "ok" | number, number]> = [
    ["project method, known project", "sessions.get", valid, "ok", 1],
    ["project method, handler failure inside the project table", "sessions.fail", valid, -32603, 1],
    ["project method, unknown project (resolveProject throws 100)", "sessions.get", { ...valid, projectId: "missing" }, 100, 1],
    ["project method, unknown project (resolveProject yields nothing)", "sessions.get", { ...valid, projectId: "nobody" }, 100, 1],
    ["project method, optional group absent", "triggers.list", { projectId: "p1", agentId: "a1" }, -32601, 1],
    ["project method, optional group absent + unknown project", "triggers.list", { projectId: "nobody", agentId: "a1" }, 100, 1],
    ["project method, invalid params + unknown project", "sessions.get", { projectId: "missing", agentId: "a1" }, -32602, 0],
    ["project method, optional group absent + invalid params", "triggers.list", { projectId: "p1" }, -32602, 0],
    ["project method, params omitted", "sessions.get", undefined, -32602, 0],
    ["project method, non-string projectId", "probe.loose", { projectId: 7 }, -32602, 0],
    ["app method, params omitted, empty schema", "connection.info", undefined, "ok", 0],
    ["app method, params omitted, required schema", "connection.projectInfo", undefined, -32602, 0],
    ["app method, invalid params", "connection.projectInfo", { projectId: 7 }, -32602, 0],
    ["app method carrying a projectId", "connection.projectInfo", { projectId: "p1" }, "ok", 0],
    ["method unknown at both levels", "nope.call", { projectId: "p1" }, -32601, 0],
    ["method unknown at both levels, params omitted", "nope.call", undefined, -32601, 0],
  ];

  it.each(cases)("%s", async (_label, method, params, expected, resolved) => {
    const f = createFixture({ projectTable: failingProjectTable() });

    const frame = single(await f.call(method, params));

    if (expected === "ok") {
      expect(frame).toMatchObject({ type: "result", id: 7, ok: true });
    } else {
      expect(frame.ok).toBe(false);
      expect(frame.error).toMatchObject({ code: expected });
    }
    expect(f.resolveProject).toHaveBeenCalledTimes(resolved);
  });
});

describe("RpcDispatcher routing", () => {
  it("routes a project-level method through projectId to the project table", async () => {
    const f = createFixture();

    const frame = single(await f.call("sessions.get", valid));

    expect(frame).toEqual({ type: "result", id: 7, ok: true, data: { params: valid, hasConn: true } });
    expect(f.resolveProject).toHaveBeenCalledTimes(1);
    expect(f.resolveProject).toHaveBeenCalledWith("p1");
    expect(f.projectHandler).toHaveBeenCalledWith(valid, expect.anything());
    expect(f.appHandler).not.toHaveBeenCalled();
  });

  it("routes an app-level method to appMethods without touching resolveProject", async () => {
    const f = createFixture();

    expect(single(await f.call("connection.info"))).toEqual({
      type: "result",
      id: 7,
      ok: true,
      data: { serverVersion: "0.1.0" },
    });
    expect(single(await f.call("connection.projectInfo", { projectId: "p1" }))).toEqual({
      type: "result",
      id: 7,
      ok: true,
      data: { id: "p1" },
    });

    expect(f.resolveProject).not.toHaveBeenCalled();
    expect(f.projectHandler).not.toHaveBeenCalled();
  });

  it("spells out the not-found and unknown-project messages", async () => {
    const f = createFixture();

    expect(single(await f.call("nope.call", { projectId: "p1" })).error).toEqual({
      code: -32601,
      message: "Method not found: nope.call",
    });
    expect(single(await f.call("triggers.list", { projectId: "p1", agentId: "a1" })).error).toEqual({
      code: -32601,
      message: "Method not found: triggers.list",
    });
    expect(single(await f.call("sessions.get", { ...valid, projectId: "missing" })).error).toEqual({
      code: 100,
      message: "Unknown project",
    });
    expect(single(await f.call("sessions.get", { ...valid, projectId: "nobody" })).error).toEqual({
      code: 100,
      message: "Unknown project: nobody",
    });
    expect(single(await f.call("sessions.get", { projectId: "missing", agentId: "a1" })).error).toEqual({
      code: -32602,
      message: "Invalid params for sessions.get",
    });
  });

  it("passes validated params through without cloning", async () => {
    const marker = new Blob(["x"], { type: "image/png" });
    const f = createFixture({
      appMethods: new Map([["probe.echo", entry(Type.Object({ file: Type.Unknown() }), (params) => params.file)]]),
    });

    const frame = single(await f.call("probe.echo", { file: marker }));

    expect(frame).toMatchObject({ ok: true });
    expect((frame as { data?: unknown }).data).toBe(marker);
  });
});

describe("RpcDispatcher params validation semantics", () => {
  it("treats omitted params identically to {} for required fields with default annotations", async () => {
    const schema = Type.Object({ mode: Type.String({ default: "fast" }) });
    const handler = vi.fn((params) => params);
    const f = createFixture({
      appMethods: new Map([["probe.requiredDefault", entry(schema, handler)]]),
    });

    expect(single(await f.call("probe.requiredDefault", undefined))).toEqual({
      type: "result",
      id: 7,
      ok: false,
      error: { code: -32602, message: "Invalid params for probe.requiredDefault" },
    });
    expect(single(await f.call("probe.requiredDefault", {}))).toEqual({
      type: "result",
      id: 7,
      ok: false,
      error: { code: -32602, message: "Invalid params for probe.requiredDefault" },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("treats omitted params identically to {} for optional fields with default annotations without injecting defaults", async () => {
    const schema = Type.Object({ limit: Type.Optional(Type.Integer({ default: 20 })) });
    const f = createFixture({
      appMethods: new Map([["probe.optionalDefault", entry(schema, (params) => params)]]),
    });

    expect(single(await f.call("probe.optionalDefault", undefined))).toEqual({
      type: "result",
      id: 7,
      ok: true,
      data: {},
    });
    expect(single(await f.call("probe.optionalDefault", {}))).toEqual({
      type: "result",
      id: 7,
      ok: true,
      data: {},
    });
  });

  it("strictly rejects unknown properties when additionalProperties is false without stripping them", async () => {
    const strictSchema = Type.Object({ name: Type.String() }, { additionalProperties: false });
    const handler = vi.fn((params) => params);
    const f = createFixture({
      appMethods: new Map([["probe.strict", entry(strictSchema, handler)]]),
    });

    expect(single(await f.call("probe.strict", { name: "ok", extra: true }))).toEqual({
      type: "result",
      id: 7,
      ok: false,
      error: { code: -32602, message: "Invalid params for probe.strict" },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(single(await f.call("probe.strict", { name: "ok" }))).toEqual({
      type: "result",
      id: 7,
      ok: true,
      data: { name: "ok" },
    });
  });

  it("strictly rejects mismatched primitive types without implicit coercion", async () => {
    const typedSchema = Type.Object({
      label: Type.String(),
      count: Type.Integer(),
      enabled: Type.Boolean(),
    });
    const handler = vi.fn((params) => params);
    const f = createFixture({
      appMethods: new Map([["probe.typed", entry(typedSchema, handler)]]),
    });

    for (const bad of [
      { label: 123, count: 1, enabled: true },
      { label: "a", count: "1", enabled: true },
      { label: "a", count: 1, enabled: "true" },
    ]) {
      expect(single(await f.call("probe.typed", bad))).toMatchObject({
        ok: false,
        error: { code: -32602, message: "Invalid params for probe.typed" },
      });
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it("does not mutate frozen params objects", async () => {
    const schema = Type.Object({
      name: Type.String(),
      limit: Type.Optional(Type.Integer({ default: 10 })),
    });
    const frozen = Object.freeze({ name: "immutable" });
    const f = createFixture({
      appMethods: new Map([["probe.frozen", entry(schema, (params) => params)]]),
    });

    const frame = single(await f.call("probe.frozen", frozen));

    expect(frame).toEqual({ type: "result", id: 7, ok: true, data: frozen });
    expect((frame as { data?: unknown }).data).toBe(frozen);
  });

  it("rejects null, primitives, and arrays for object schemas and preserves null for nullable schemas", async () => {
    const f = createFixture({
      appMethods: new Map([
        ["probe.obj", entry(emptySchema, (params) => params)],
        ["probe.null", entry(Type.Null(), (params) => params)],
      ]),
    });

    for (const bad of [null, 42, "text", []]) {
      expect(single(await f.call("probe.obj", bad))).toMatchObject({
        ok: false,
        error: { code: -32602, message: "Invalid params for probe.obj" },
      });
    }
    expect(single(await f.call("probe.null", null))).toEqual({
      type: "result",
      id: 7,
      ok: true,
      data: null,
    });
  });

  it("enforces the same zero-clone, strict-type, and additionalProperties rules on projectMethods", async () => {
    const blobSchema = Type.Object({ projectId: Type.String(), file: Type.Unknown() });
    const strictSchema = Type.Object(
      { projectId: Type.String(), name: Type.String() },
      { additionalProperties: false },
    );
    const defaultSchema = Type.Object({ projectId: Type.String(), mode: Type.String({ default: "fast" }) });
    const strictHandler = vi.fn((params) => params);
    const defaultHandler = vi.fn((params) => params);
    const projectTable = new Map<string, RpcHandlerEntry>([
      ["probe.upload", entry(blobSchema, (params) => params.file)],
      ["probe.strictProject", entry(strictSchema, strictHandler)],
      ["probe.defaultProject", entry(defaultSchema, defaultHandler)],
    ]);
    const f = createFixture({
      projectTable,
      projectMethods: new Map<string, { params: TSchema }>([
        ["probe.upload", { params: blobSchema }],
        ["probe.strictProject", { params: strictSchema }],
        ["probe.defaultProject", { params: defaultSchema }],
      ]),
    });

    const blob = new Blob(["img"], { type: "image/png" });
    const uploadFrame = single(await f.call("probe.upload", { projectId: "p1", file: blob }));
    expect(uploadFrame).toMatchObject({ ok: true });
    expect((uploadFrame as { data?: unknown }).data).toBe(blob);

    expect(single(await f.call("probe.strictProject", { projectId: "p1", name: "ok", extra: true }))).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for probe.strictProject" },
    });
    expect(single(await f.call("probe.strictProject", { projectId: "p1", name: 42 }))).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for probe.strictProject" },
    });
    expect(single(await f.call("probe.defaultProject", undefined))).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for probe.defaultProject" },
    });
    expect(single(await f.call("probe.defaultProject", { projectId: "p1" }))).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for probe.defaultProject" },
    });
    expect(strictHandler).not.toHaveBeenCalled();
    expect(defaultHandler).not.toHaveBeenCalled();
    expect(f.resolveProject).toHaveBeenCalledTimes(1);
  });
});

describe("RpcDispatcher handler errors", () => {
  it("maps a plain error to -32603 and logs a warning", async () => {
    const f = createFixture();

    const frame = single(await f.call("app.fail"));

    expect(frame).toEqual({ type: "result", id: 7, ok: false, error: { code: -32603, message: "boom" } });
    expect(f.logger.warn).toHaveBeenCalledTimes(1);
    expect(f.logger.warn).toHaveBeenCalledWith({ err: expect.any(Error), method: "app.fail" }, "rpc method failed");
  });

  it("keeps the code and data of a handler-thrown RpcAppError without logging", async () => {
    const f = createFixture();

    expect(single(await f.call("app.conflict"))).toEqual({
      type: "result",
      id: 7,
      ok: false,
      error: { code: 102, message: "already running", data: { retry: false } },
    });
    expect(f.logger.warn).not.toHaveBeenCalled();
  });

  it("maps core NotFoundError and ValidationError to 100 and -32602 without logging", async () => {
    const f = createFixture();

    expect(single(await f.call("app.notFound")).error).toEqual({ code: 100, message: "Session not found" });
    expect(single(await f.call("app.invalid")).error).toEqual({ code: -32602, message: "bad input" });
    expect(f.logger.warn).not.toHaveBeenCalled();
  });

  it("maps an unexpected resolveProject failure to -32603 with a warning", async () => {
    const f = createFixture({
      resolveProject: () => {
        throw new Error("registry exploded");
      },
    });

    expect(single(await f.call("sessions.get", valid)).error).toEqual({ code: -32603, message: "registry exploded" });
    expect(f.logger.warn).toHaveBeenCalledWith(
      { err: expect.any(Error), method: "sessions.get" },
      "rpc resolve project failed",
    );
  });
});

describe("RpcDispatcher beforeCall", () => {
  it("hands the frame itself to beforeCall before any routing", async () => {
    const beforeCall = vi.fn();
    const f = createFixture({ beforeCall });

    await f.call("sessions.get", valid);
    await f.call("connection.info");

    expect(beforeCall.mock.calls.map(([frame]) => frame)).toEqual([
      { type: "call", id: expect.any(Number), method: "sessions.get", params: valid },
      { type: "call", id: expect.any(Number), method: "connection.info" },
    ]);
  });
  it("turns a rejected barrier into -32603 for every frame", async () => {
    const f = createFixture({
      beforeCall: () => {
        throw new Error("store not ready");
      },
    });

    for (const [method, params] of [
      ["nope.call", undefined],
      ["sessions.get", { projectId: "missing" }],
      ["connection.info", undefined],
    ] as const) {
      expect(single(await f.call(method, params)).error).toEqual({ code: -32603, message: "store not ready" });
    }

    expect(f.resolveProject).not.toHaveBeenCalled();
    expect(f.projectHandler).not.toHaveBeenCalled();
    expect(f.appHandler).not.toHaveBeenCalled();
    expect(f.logger.warn).toHaveBeenCalledTimes(3);
  });

  it("runs once per frame before any routing, including unknown methods and invalid params", async () => {
    const order: string[] = [];
    const f = createFixture({
      beforeCall: async () => {
        order.push("before");
        await Promise.resolve();
        order.push("after");
      },
    });
    f.resolveProject.mockImplementation((projectId: string) => {
      order.push(`resolve:${projectId}`);
      return { methods: new Map() };
    });

    await f.call("sessions.get", valid);
    await f.call("nope.call");
    await f.call("sessions.get", { projectId: 1 });

    expect(order.slice(0, 3)).toEqual(["before", "after", "resolve:p1"]);
    expect(order.filter((step) => step === "before")).toHaveLength(3);
  });

  it("keeps the code of a barrier that rejects with RpcAppError", async () => {
    const f = createFixture({
      beforeCall: () => {
        throw new RpcAppError(102, "store is rebuilding");
      },
    });

    expect(single(await f.call("connection.info")).error).toEqual({ code: 102, message: "store is rebuilding" });
    expect(f.logger.warn).not.toHaveBeenCalled();
  });

  it.each([
    [
      "project table",
      "sessions.get",
      valid,
      sessionSchema,
      (table: Map<string, RpcHandlerEntry>, beforeCall: () => Promise<void>) =>
        createFixture({ projectTable: table, beforeCall }),
    ],
    [
      "app table",
      "connection.info",
      undefined,
      emptySchema,
      (table: Map<string, RpcHandlerEntry>, beforeCall: () => Promise<void>) =>
        createFixture({ appMethods: table, beforeCall }),
    ],
  ] as const)(
    "looks the handler up after the barrier, so a method withdrawn from the %s while beforeCall waits is not found",
    async (_label, method, params, schema, mount) => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const handler = vi.fn(() => "stale");
      const table = new Map<string, RpcHandlerEntry>([[method, entry(schema, handler)]]);
      const f = mount(table, () => gate);

      const pending = f.call(method, params);
      table.delete(method);
      release();

      expect(single(await pending)).toEqual({
        type: "result",
        id: 7,
        ok: false,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
      expect(handler).not.toHaveBeenCalled();
    },
  );
});
