import { afterEach, describe, expect, it } from "vitest";
import { Type } from "@sinclair/typebox";
import { rpcMethodSchemas } from "@spherse/contracts";
import {
  assertDisjointMethodNames,
  defineAppGroup,
  defineChannel,
  defineProjectGroup,
  projectMethodIndex,
  type AnyRpcChannel,
  type AnyRpcGroup,
  type RpcHandlerEntry,
} from "../registry/index.js";
import { defineChannels } from "../registry/define.js";
import { createRpcRegistry } from "../registry/registry.js";
import { mountGroup, type MountedGroup } from "../testing.js";

function sessionDeleteGroup(name: string): AnyRpcGroup {
  return defineProjectGroup({
    name,
    inject: ["sessions"],
    methods: {
      "sessions.delete": (_ctx, config) => () => ({
        ok: typeof config.chat.startDetachedRun === "function",
      }),
    },
  });
}

function sessionRenameGroup(name: string): AnyRpcGroup {
  return defineProjectGroup({
    name,
    inject: ["sessions"],
    methods: {
      "sessions.rename": () => (params) => ({
        id: params.sessionId,
        agentId: params.agentId,
        title: params.title,
        createdAt: 0,
        updatedAt: 0,
        status: "active",
      }),
    },
  });
}

const sessionsObserved: Array<{ seen: unknown; tag: string; hasRegistry: boolean }> = [];

const sessionsGroup = defineProjectGroup<{ tag: string }>({
  name: "rpc-sessions",
  inject: ["sessions"],
  methods: {
    "sessions.listProject": (ctx, config) => (params) => {
      const seen = ctx.sessions.listProjectSessions(params.perPage ?? 10);
      sessionsObserved.push({
        seen,
        tag: config.tag,
        hasRegistry: config.rpc.methods instanceof Map,
      });
      return { ok: true, sessions: [], byAgent: {} };
    },
  },
});

const optionalMemory = defineProjectGroup({
  name: "rpc-memory",
  inject: ["memory"],
  optional: true,
  methods: {
    "agents.getMemoryConfig": () => () => ({ enabled: true, core: "", coreLimit: 100 }),
  },
});

const needsMissing = defineProjectGroup({
  name: "rpc-needs-missing",
  inject: ["missingService"],
  methods: { "agents.getMcp": () => () => ({ servers: [] }) },
});

const pingChannel = defineChannel({
  name: "ping-channel",
  channel: "ping",
  attach: (_ctx, _config, emit) => {
    emit({ type: "ping", payload: null });
    return () => {};
  },
});

describe("defineProjectGroup / defineAppGroup", () => {
  it("returns an object component whose methodSchemas reference rpcMethodSchemas directly", () => {
    const group = sessionDeleteGroup("rpc-echo");

    expect(group.name).toBe("rpc-echo");
    expect(group.inject).toEqual(["sessions"]);
    expect(group.optional).toBe(false);
    expect(typeof group.apply).toBe("function");
    expect([...group.methodSchemas.keys()]).toEqual(["sessions.delete"]);
    expect(group.methodSchemas.get("sessions.delete")?.params).toBe(rpcMethodSchemas["sessions.delete"].params);
  });

  it("defineAppGroup yields a required group whose config is the registry", () => {
    const group = defineAppGroup({
      name: "rpc-settings",
      inject: ["models"],
      methods: {
        "settings.supportedProviders": (ctx) => () => {
          expect(typeof ctx.models.getChatModels).toBe("function");
          return {};
        },
      },
    });

    expect(group.optional).toBe(false);
    expect([...group.methodSchemas.keys()]).toEqual(["settings.supportedProviders"]);
    expect(group.methodSchemas.get("settings.supportedProviders")?.params).toBe(
      rpcMethodSchemas["settings.supportedProviders"].params,
    );
  });

  it("accepts an empty methods map", () => {
    const group = defineProjectGroup({ name: "rpc-empty", methods: {} });

    expect(group.methodSchemas.size).toBe(0);
  });

  it.each([
    ["unknown method name", { "probe.unknown": () => () => ({ ok: true }) }, /unknown rpc method "probe\.unknown"/],
    ["prototype property toString", { toString: () => () => ({ ok: true }) }, /unknown rpc method "toString"/],
    ["prototype property constructor", { constructor: () => () => ({ ok: true }) }, /unknown rpc method "constructor"/],
    ["undefined binder", { "sessions.delete": undefined }, /method "sessions\.delete" with a non-function binder/],
    ["null binder", { "sessions.delete": null }, /method "sessions\.delete" with a non-function binder/],
    [
      "object binder",
      { "sessions.delete": { params: Type.Object({}), bind: () => () => ({ ok: true }) } },
      /method "sessions\.delete" with a non-function binder/,
    ],
    ["unknown method checked before non-function binder", { "probe.unknown": undefined }, /unknown rpc method "probe\.unknown"/],
  ])("rejects %s at definition time", (_label, methods, pattern) => {
    expect(() => defineProjectGroup({ name: "rpc-bad", methods: methods as never })).toThrow(pattern);
    expect(() => defineAppGroup({ name: "rpc-bad", methods: methods as never })).toThrow(pattern);
  });

  it.each([
    ["optional group injecting a base service", { name: "o1", optional: true, inject: ["sessions"] }, /optional rpc group "o1" may only inject capability services/],
    ["optional group mixing capability and base services", { name: "o2", optional: true, inject: ["triggers", "sessions"] }, /may only inject capability services .*got sessions/],
    ["optional group without inject", { name: "o3", optional: true }, /optional rpc group "o3" must inject a capability service/],
    ["required group injecting a capability service", { name: "r1", inject: ["data"] }, /required rpc group "r1" must not inject capability services \(data\)/],
    ["required group injecting mcp", { name: "r-mcp", inject: ["mcp"] }, /required rpc group "r-mcp" must not inject capability services \(mcp\)/],
    ["required group injecting several capability services", { name: "r2", inject: ["memory", "triggers"] }, /must not inject capability services \(memory, triggers\)/],
    ["optional group via object-form inject", { name: "o4", optional: true, inject: { sessions: undefined } }, /may only inject capability services/],
    ["required group via object-form inject", { name: "r3", inject: { data: undefined } }, /must not inject capability services \(data\)/],
  ])("rejects %s at definition time", (_label, options, pattern) => {
    expect(() => defineProjectGroup({ methods: { "sessions.delete": () => () => ({ ok: true }) }, ...options })).toThrow(
      pattern,
    );
  });

  it.each([
    ["optional + capability", { name: "a", optional: true, inject: ["memory"] }],
    ["optional + capability via object form", { name: "b", optional: true, inject: { triggers: undefined } }],
    ["optional + mcp", { name: "m", optional: true, inject: ["mcp"] }],
    ["required + base services", { name: "c", inject: ["project", "sessions"] }],
    ["required without inject", { name: "e" }],
  ])("accepts %s", (_label, options) => {
    const group = defineProjectGroup({ methods: { "sessions.delete": () => () => ({ ok: true }) }, ...options });

    const { optional, inject } = options as { optional?: boolean; inject?: unknown };

    expect(group.optional).toBe(optional === true);
    expect(group.inject).toEqual(inject);
  });

  it.each([
    ["optional channel injecting a base service", { name: "oc", optional: true, inject: ["project"] }, /optional rpc bus channel "oc" may only inject capability services/],
    ["optional channel without inject", { name: "oc2", optional: true }, /optional rpc bus channel "oc2" must inject a capability service/],
    ["required channel injecting a capability service", { name: "rc", inject: ["data"] }, /required rpc bus channel "rc" must not inject capability services \(data\)/],
  ])("defineChannel rejects %s at definition time", (_label, options, pattern) => {
    expect(() => defineChannel({ channel: "c", attach: () => () => {}, ...options })).toThrow(pattern);
    expect(() => defineChannels({ channels: { c: () => () => {} }, ...options })).toThrow(pattern);
  });

  it("defineChannel / defineChannels expose the channel names and the optional flag", () => {
    const single = defineChannel({ name: "one", channel: "agent", attach: () => () => {} });
    const multi = defineChannels({
      name: "many",
      inject: ["triggers"],
      optional: true,
      channels: { agent: () => () => {}, session: () => () => {} },
    });

    expect([single.channelNames, single.optional]).toEqual([["agent"], false]);
    expect([multi.channelNames, multi.optional, multi.inject]).toEqual([["agent", "session"], true, ["triggers"]]);
  });

  it("keeps the contract params schema and defers binder execution to apply time", async () => {
    let binds = 0;
    const deferred = defineProjectGroup({
      name: "rpc-deferred",
      methods: {
        "agents.getTheme": () => {
          binds += 1;
          return (params) => params.id;
        },
      },
    });

    expect(binds).toBe(0);
    expect(deferred.methodSchemas.get("agents.getTheme")?.params).toBe(rpcMethodSchemas["agents.getTheme"].params);

    const result = await mountGroup(deferred);
    try {
      expect(binds).toBe(1);
      const entry = result.methods.get("agents.getTheme");
      expect(entry?.handler({ projectId: "p1", id: "x" }, { chatAttachment: () => undefined })).toBe("x");
    } finally {
      await result.dispose();
    }
  });
});

describe("projectMethodIndex", () => {
  it("merges the schema index of every project group", () => {
    const index = projectMethodIndex([sessionDeleteGroup("a"), sessionRenameGroup("b")]);

    expect([...index.keys()]).toEqual(["sessions.delete", "sessions.rename"]);
    expect(index.get("sessions.delete")?.params).toBe(rpcMethodSchemas["sessions.delete"].params);
  });

  it("rejects the same method declared by two project groups", () => {
    expect(() => projectMethodIndex([sessionDeleteGroup("a"), sessionDeleteGroup("b")])).toThrow(
      /Duplicate rpc method: sessions\.delete/,
    );
  });

  it("returns an empty index for no groups", () => {
    expect(projectMethodIndex([]).size).toBe(0);
  });
});

describe("assertDisjointMethodNames", () => {
  it("accepts disjoint tiers and empty tables", () => {
    expect(() =>
      assertDisjointMethodNames(new Map([["connection.info", {}]]), new Map([["sessions.get", {}]])),
    ).not.toThrow();
    expect(() => assertDisjointMethodNames(new Map(), new Map())).not.toThrow();
  });

  it("rejects a method declared at both levels and names it", () => {
    const app = new Map([["skills.list", {}], ["connection.info", {}]]);
    const project = new Map([["skills.create", {}], ["skills.list", {}]]);

    expect(() => assertDisjointMethodNames(app, project)).toThrow(
      /Rpc methods declared at both app and project level: skills\.list/,
    );
  });
});

describe("group registration on a real agent host", () => {
  const mounted: MountedGroup[] = [];
  const conn = { chatAttachment: () => undefined };

  afterEach(async () => {
    sessionsObserved.length = 0;
    for (const result of mounted.splice(0)) await result.dispose();
  });

  async function mount(
    group: AnyRpcGroup | AnyRpcChannel,
    options: Parameters<typeof mountGroup>[1] = {},
  ): Promise<MountedGroup> {
    const result = await mountGroup(group, options);
    mounted.push(result);
    return result;
  }

  const handlerOf = (result: MountedGroup, name: string) => {
    const entry = result.methods.get(name);
    if (!entry) throw new Error(`method ${name} is not registered`);
    return entry;
  };

  const sessionsStub = {
    listProjectSessions: (n: number) => ({ sessions: [], byAgent: {}, n }),
  };

  it("registers each method with its contract params schema and a handler bound to ctx and config", async () => {
    const result = await mount(sessionsGroup, { services: { sessions: sessionsStub }, config: { tag: "t-1" } });
    const entry = handlerOf(result, "sessions.listProject");

    expect(entry.params).toBe(sessionsGroup.methodSchemas.get("sessions.listProject")?.params);
    expect(entry.params).toBe(rpcMethodSchemas["sessions.listProject"].params);
    expect(await entry.handler({ projectId: "p1", perPage: 3 }, conn)).toEqual({
      ok: true,
      sessions: [],
      byAgent: {},
    });
    expect(sessionsObserved).toEqual([
      {
        seen: { sessions: [], byAgent: {}, n: 3 },
        tag: "t-1",
        hasRegistry: true,
      },
    ]);
  });

  it("hands the registry-bound config to plain project groups", async () => {
    const result = await mount(sessionDeleteGroup("rpc-echo"), { services: { sessions: sessionsStub } });

    expect(
      await handlerOf(result, "sessions.delete").handler({ projectId: "p1", agentId: "a1", sessionId: "s1" }, conn),
    ).toEqual({ ok: true });
  });

  it("removes every registered method when the group is disposed", async () => {
    const result = await mount(sessionsGroup, { services: { sessions: sessionsStub }, config: { tag: "t" } });
    expect(result.methods.size).toBe(1);

    await result.dispose();

    expect(result.methods.size).toBe(0);
  });

  it("lets config override the default chat starter", async () => {
    const calls: unknown[][] = [];
    const send = defineProjectGroup({
      name: "rpc-send",
      methods: {
        "sessions.sendMessage": (_ctx, config) => async (params) => {
          await config.chat.startDetachedRun(params.agentId, params.sessionId, params.content);
          return { ok: true };
        },
      },
    });
    const result = await mount(send, {
      config: { chat: { startDetachedRun: async (...args: unknown[]) => void calls.push(args) } },
    });

    expect(
      await handlerOf(result, "sessions.sendMessage").handler(
        { projectId: "p1", agentId: "a", sessionId: "s", content: "hi" },
        conn,
      ),
    ).toEqual({ ok: true });
    expect(calls).toEqual([["a", "s", "hi"]]);
  });

  it("throws when a second group registers an existing method on the same registry", async () => {
    const rpc = createRpcRegistry();
    await mount(sessionDeleteGroup("first"), { services: { sessions: sessionsStub }, config: { rpc } });
    const original = rpc.methods.get("sessions.delete");

    await expect(
      mountGroup(sessionDeleteGroup("second"), { services: { sessions: sessionsStub }, config: { rpc } }),
    ).rejects.toThrow(/Duplicate rpc method: sessions\.delete/);

    expect(rpc.methods.size).toBe(1);
    expect(rpc.methods.get("sessions.delete")).toBe(original);
  });

  it("leaves no partial registration behind when a group fails mid-way", async () => {
    const rpc = createRpcRegistry();
    const original: RpcHandlerEntry = { params: Type.Object({}), handler: () => "original" };
    rpc.methods.set("sessions.delete", original);
    const clashing = defineProjectGroup({
      name: "clashing",
      inject: ["sessions"],
      methods: {
        "sessions.rename": () => () => ({
          id: "s1",
          agentId: "a1",
          title: "t",
          createdAt: 0,
          updatedAt: 0,
          status: "active",
        }),
        "sessions.delete": () => () => ({ ok: true }),
        "sessions.sendMessage": () => () => ({ ok: true }),
      },
    });

    await expect(mountGroup(clashing, { services: { sessions: sessionsStub }, config: { rpc } })).rejects.toThrow(
      /Duplicate rpc method: sessions\.delete/,
    );

    expect([...rpc.methods.keys()]).toEqual(["sessions.delete"]);
    expect(rpc.methods.get("sessions.delete")).toBe(original);
  });

  it("throws when two channels claim the same name on one registry", async () => {
    const rpc = createRpcRegistry();
    await mount(pingChannel, { config: { rpc } });

    await expect(mountGroup(pingChannel, { config: { rpc } })).rejects.toThrow(/Duplicate rpc bus channel: ping/);

    expect([...rpc.channels.keys()]).toEqual(["ping"]);
  });

  it("fails mounting a required group whose injected service is absent", async () => {
    await expect(mountGroup(needsMissing)).rejects.toThrow(
      /"rpc-needs-missing" is not ACTIVE after await \(state=PENDING\); it is waiting for injected services: missingService/,
    );
  });

  it("mounts an optional group in PENDING without registering its methods", async () => {
    const result = await mount(optionalMemory);

    expect(result.methods.size).toBe(0);
  });

  it("refuses to replace the host's own models service with a stub", async () => {
    await expect(
      mountGroup(sessionsGroup, { services: { models: {}, sessions: sessionsStub }, config: { tag: "t" } }),
    ).rejects.toThrow(/service "models" has been registered/);
  });

  it("wraps detach so it is idempotent and safe after the provider is disposed", async () => {
    const result = await mount(pingChannel);
    expect(result.methods.size).toBe(0);
    expect([...result.channels.keys()]).toEqual(["ping"]);
    const provider = result.channels.get("ping");
    if (!provider) throw new Error("channel missing");

    const emitted: unknown[] = [];
    const detach = provider.attach((event) => emitted.push(event));
    expect(emitted).toEqual([{ type: "ping", payload: null }]);
    detach();
    detach();

    await result.dispose();

    expect(result.channels.size).toBe(0);
    expect(() => detach()).not.toThrow();
  });
});
