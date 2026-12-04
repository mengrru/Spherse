import { afterEach, describe, expect, it } from "vitest";
import { Type } from "@sinclair/typebox";
import {
  assertDisjointMethodNames,
  defineAppGroup,
  defineChannel,
  defineProjectGroup,
  method,
  projectMethodIndex,
  type AnyRpcChannel,
  type AnyRpcGroup,
  type ProjectGroupConfig,
  type RpcHandlerEntry,
} from "../registry/index.js";
import { defineChannels } from "../registry/define.js";
import { createRpcRegistry } from "../registry/registry.js";
import { mountGroup, type MountedGroup } from "../testing.js";

const echoParams = Type.Object({ text: Type.String() });

const echo = method(echoParams, (_ctx, config: ProjectGroupConfig) => (params) => ({
  text: params.text,
  hasChat: typeof config.chat.startDetachedRun === "function",
}));

function echoGroup(name: string, methodName = "probe.echo"): AnyRpcGroup {
  return defineProjectGroup({ name, inject: ["sessions"], methods: { [methodName]: echo } });
}

const sessionsGroup = defineProjectGroup<{ tag: string }>({
  name: "rpc-sessions",
  inject: ["sessions"],
  methods: {
    "sessions.tick": method(Type.Object({ n: Type.Integer() }), (ctx, config) => (params) => ({
      seen: ctx.sessions.listProjectSessions(params.n),
      tag: config.tag,
      hasRegistry: config.rpc.methods instanceof Map,
    })),
  },
});

const optionalMemory = defineProjectGroup({
  name: "rpc-memory",
  inject: ["memory"],
  optional: true,
  methods: { "agents.getMemoryConfig": method(Type.Object({ agentId: Type.String() }), () => () => ({ ok: true })) },
});

const needsMcp = defineProjectGroup({
  name: "rpc-needs-mcp",
  inject: ["mcp"],
  methods: { "mcp.ping": method(Type.Object({}), () => () => "pong") },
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
  it("returns an object component that carries its method schema index", () => {
    const group = echoGroup("rpc-echo");

    expect(group.name).toBe("rpc-echo");
    expect(group.inject).toEqual(["sessions"]);
    expect(group.optional).toBe(false);
    expect(typeof group.apply).toBe("function");
    expect([...group.methodSchemas.keys()]).toEqual(["probe.echo"]);
    expect(group.methodSchemas.get("probe.echo")?.params).toBe(echoParams);
  });

  it("defineAppGroup yields a required group whose config is the registry", () => {
    const group = defineAppGroup({
      name: "rpc-chat",
      inject: ["models"],
      methods: { "chat.models": method(Type.Object({}), (ctx) => () => typeof ctx.models.getChatModels) },
    });

    expect(group.optional).toBe(false);
    expect([...group.methodSchemas.keys()]).toEqual(["chat.models"]);
  });

  it.each([
    ["optional group injecting a base service", { name: "o1", optional: true, inject: ["sessions"] }, /optional rpc group "o1" may only inject capability services/],
    ["optional group mixing capability and base services", { name: "o2", optional: true, inject: ["triggers", "sessions"] }, /may only inject capability services .*got sessions/],
    ["optional group without inject", { name: "o3", optional: true }, /optional rpc group "o3" must inject a capability service/],
    ["required group injecting a capability service", { name: "r1", inject: ["data"] }, /required rpc group "r1" must not inject capability services \(data\)/],
    ["required group injecting several capability services", { name: "r2", inject: ["memory", "triggers"] }, /must not inject capability services \(memory, triggers\)/],
    ["optional group via object-form inject", { name: "o4", optional: true, inject: { sessions: undefined } }, /may only inject capability services/],
    ["required group via object-form inject", { name: "r3", inject: { data: undefined } }, /must not inject capability services \(data\)/],
  ])("rejects %s at definition time", (_label, options, pattern) => {
    expect(() => defineProjectGroup({ methods: { "x.y": echo }, ...options })).toThrow(pattern);
  });

  it.each([
    ["optional + capability", { name: "a", optional: true, inject: ["memory"] }],
    ["optional + capability via object form", { name: "b", optional: true, inject: { triggers: undefined } }],
    ["required + base services", { name: "c", inject: ["project", "sessions"] }],
    ["required + mcp", { name: "d", inject: ["mcp"] }],
    ["required without inject", { name: "e" }],
  ])("accepts %s", (_label, options) => {
    const group = defineProjectGroup({ methods: { "x.y": echo }, ...options });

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

  it("method keeps the params schema and defers binding to apply time", () => {
    let binds = 0;
    const definition = method(Type.Object({ a: Type.String() }), () => {
      binds += 1;
      return (params) => params.a;
    });

    expect(binds).toBe(0);
    expect(definition.params).toBeDefined();
    expect(definition.bind({} as never, { chat: {} } as never)({ a: "x" }, { chatAttachment: () => undefined })).toBe("x");
    expect(binds).toBe(1);
  });
});

describe("projectMethodIndex", () => {
  it("merges the schema index of every project group", () => {
    const index = projectMethodIndex([echoGroup("a"), echoGroup("b", "probe.other")]);

    expect([...index.keys()]).toEqual(["probe.echo", "probe.other"]);
    expect(index.get("probe.echo")?.params).toBe(echoParams);
  });

  it("rejects the same method declared by two project groups", () => {
    expect(() => projectMethodIndex([echoGroup("a"), echoGroup("b")])).toThrow(/Duplicate rpc method: probe\.echo/);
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

  it("registers each method with its params schema and a handler bound to ctx and config", async () => {
    const result = await mount(sessionsGroup, { services: { sessions: sessionsStub }, config: { tag: "t-1" } });
    const entry = handlerOf(result, "sessions.tick");

    expect(entry.params).toBe(sessionsGroup.methodSchemas.get("sessions.tick")?.params);
    expect(await entry.handler({ n: 3 }, conn)).toEqual({
      seen: { sessions: [], byAgent: {}, n: 3 },
      tag: "t-1",
      hasRegistry: true,
    });
  });

  it("hands the registry-bound config to plain project groups", async () => {
    const result = await mount(echoGroup("rpc-echo"), { services: { sessions: sessionsStub } });

    expect(await handlerOf(result, "probe.echo").handler({ text: "hi" }, conn)).toEqual({ text: "hi", hasChat: true });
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
        "sessions.send": method(Type.Object({ content: Type.String() }), (_ctx, config) => async (params) => {
          await config.chat.startDetachedRun("a", "s", params.content);
          return { ok: true };
        }),
      },
    });
    const result = await mount(send, {
      config: { chat: { startDetachedRun: async (...args: unknown[]) => void calls.push(args) } },
    });

    expect(await handlerOf(result, "sessions.send").handler({ content: "hi" }, conn)).toEqual({ ok: true });
    expect(calls).toEqual([["a", "s", "hi"]]);
  });

  it("throws when a second group registers an existing method on the same registry", async () => {
    const rpc = createRpcRegistry();
    await mount(echoGroup("first"), { services: { sessions: sessionsStub }, config: { rpc } });
    const original = rpc.methods.get("probe.echo");

    await expect(mountGroup(echoGroup("second"), { services: { sessions: sessionsStub }, config: { rpc } })).rejects.toThrow(
      /Duplicate rpc method: probe\.echo/,
    );

    expect(rpc.methods.size).toBe(1);
    expect(rpc.methods.get("probe.echo")).toBe(original);
  });

  it("leaves no partial registration behind when a group fails mid-way", async () => {
    const rpc = createRpcRegistry();
    const original: RpcHandlerEntry = { params: Type.Object({}), handler: () => "original" };
    rpc.methods.set("probe.echo", original);
    const clashing = defineProjectGroup({
      name: "clashing",
      inject: ["sessions"],
      methods: {
        "probe.fresh": method(Type.Object({}), () => () => "fresh"),
        "probe.echo": echo,
        "probe.late": method(Type.Object({}), () => () => "late"),
      },
    });

    await expect(mountGroup(clashing, { services: { sessions: sessionsStub }, config: { rpc } })).rejects.toThrow(
      /Duplicate rpc method: probe\.echo/,
    );

    expect([...rpc.methods.keys()]).toEqual(["probe.echo"]);
    expect(rpc.methods.get("probe.echo")).toBe(original);
  });

  it("throws when two channels claim the same name on one registry", async () => {
    const rpc = createRpcRegistry();
    await mount(pingChannel, { config: { rpc } });

    await expect(mountGroup(pingChannel, { config: { rpc } })).rejects.toThrow(/Duplicate rpc bus channel: ping/);

    expect([...rpc.channels.keys()]).toEqual(["ping"]);
  });

  it("fails mounting a required group whose injected service is absent", async () => {
    await expect(mountGroup(needsMcp)).rejects.toThrow(
      /"rpc-needs-mcp" is not ACTIVE after await \(state=PENDING\); it is waiting for injected services: mcp/,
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
