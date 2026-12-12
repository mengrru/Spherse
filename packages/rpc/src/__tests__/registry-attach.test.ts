import { afterEach, describe, expect, it, vi } from "vitest";
import type { Component, Context } from "@spherse/core";
import { createAgentHost, type AgentHost } from "@spherse/core";
import { busAgentSessionChannels, busTriggerChannel } from "../bus/index.js";
import {
  attachAppRpc,
  attachProjectRpc,
  closeProject,
  defineAppGroup,
  defineChannel,
  defineProjectGroup,
  type AnyRpcChannel,
  type AnyRpcGroup,
  type ProjectChatHub,
  type RpcRegistry,
} from "../registry/index.js";
import { closeRealProject, openRealProject, type RealProject } from "./registry-test-support.js";

const conn = { chatAttachment: () => undefined };

const echo = defineProjectGroup({
  name: "rpc-echo",
  inject: ["project"],
  methods: { "content.fileTree": (ctx) => () => [ctx.project.projectId] },
});

const sender = defineProjectGroup({
  name: "rpc-sessions",
  inject: ["sessions"],
  methods: {
    "sessions.sendMessage": (_ctx, config) => async (params) => {
      await config.chat.startDetachedRun(params.agentId, params.sessionId, params.content);
      return { ok: true };
    },
  },
});

const needsMissing = defineProjectGroup({
  name: "rpc-needs-missing",
  inject: ["missingService"],
  methods: { "agents.getMcp": () => () => ({ servers: [] }) },
});

const optionalMemory = defineProjectGroup({
  name: "rpc-memory",
  inject: ["memory"],
  optional: true,
  methods: {
    "agents.getMemoryConfig": (ctx) => () => ({
      enabled: true,
      core: (ctx.memory as { marker?: string }).marker ?? "",
      coreLimit: 100,
    }),
  },
});

const memoryStub: Component = {
  name: "memory-stub",
  apply(ctx) {
    ctx.provide("memory", { marker: "stub" });
  },
};

const appInfo = defineAppGroup<{ appVersion: string }>({
  name: "rpc-connection",
  inject: ["models"],
  methods: {
    "connection.info": (ctx, config) => () => ({
      serverVersion: "0.0.0",
      authRequired: typeof ctx.models.getChatModels === "function",
      apiVersion: "1",
      appVersion: config.appVersion,
    }),
  },
});

const needsSessions = defineAppGroup({
  name: "rpc-needs-sessions",
  inject: ["sessions"],
  methods: { "sessions.listProject": () => () => ({ ok: true, sessions: [], byAgent: {} }) },
});

const optionalChannel = defineChannel({
  name: "optional-channel",
  inject: ["triggers"],
  optional: true,
  channel: "optional",
  attach: () => () => {},
});

interface HubProbe {
  port: ProjectChatHub;
  started: Array<[unknown, string, string, string]>;
  closed: unknown[];
  onClose?: () => void;
}

function hubProbe(onClose?: () => void): HubProbe {
  const probe: HubProbe = {
    started: [],
    closed: [],
    onClose,
    port: {
      startDetachedRun: async (runtime, agentId, sessionId, content) => {
        probe.started.push([runtime, agentId, sessionId, content]);
      },
      closeRuntime: (runtime) => {
        probe.closed.push(runtime);
        probe.onClose?.();
      },
    },
  };
  return probe;
}

describe("attachProjectRpc / attachAppRpc / closeProject on a real core project", () => {
  const projects: RealProject[] = [];
  const hosts: AgentHost[] = [];

  afterEach(async () => {
    for (const project of projects.splice(0)) await closeRealProject(project);
    for (const host of hosts.splice(0)) await host.dispose();
  });

  async function open(options: Parameters<typeof openRealProject>[0] = {}): Promise<RealProject> {
    const project = await openRealProject(options);
    projects.push(project);
    return project;
  }

  async function newHost(): Promise<AgentHost> {
    const host = await createAgentHost();
    hosts.push(host);
    return host;
  }

  describe("attachProjectRpc", () => {
    it("mounts required groups on the project ctx and returns the project registry", async () => {
      const project = await open();

      const rpc = await attachProjectRpc(project.handle, { chatHub: hubProbe().port, groups: [echo, sender] });

      expect([...rpc.methods.keys()]).toEqual(["content.fileTree", "sessions.sendMessage"]);
      expect(rpc.channels.size).toBe(0);
      const entry = rpc.methods.get("content.fileTree");
      if (!entry) throw new Error("content.fileTree missing");
      expect(await entry.handler({ projectId: project.handle.project.projectId }, conn)).toEqual([
        project.handle.project.projectId,
      ]);
    });

    it("hands the groups a chat starter bound to handle.sessions", async () => {
      const project = await open();
      const hub = hubProbe();
      const rpc = await attachProjectRpc(project.handle, { chatHub: hub.port, groups: [sender] });
      const entry = rpc.methods.get("sessions.sendMessage");
      if (!entry) throw new Error("sessions.sendMessage missing");

      expect(
        await entry.handler({ projectId: project.handle.project.projectId, agentId: "a", sessionId: "s", content: "hi" }, conn),
      ).toEqual({ ok: true });

      expect(hub.started).toHaveLength(1);
      expect(hub.started[0]).toEqual([project.handle.sessions, "a", "s", "hi"]);
      expect(hub.started[0][0]).toBe(project.handle.sessions);
    });

    it("mounts channels into the same registry", async () => {
      const project = await open();

      const rpc = await attachProjectRpc(project.handle, {
        chatHub: hubProbe().port,
        groups: [echo],
        channels: [busAgentSessionChannels, busTriggerChannel],
      });

      expect([...rpc.methods.keys()]).toEqual(["content.fileTree"]);
      expect([...rpc.channels.keys()]).toEqual(["agent", "session", "trigger"]);
    });

    it("hands the extra config to project groups and channels next to the fixed rpc and chat", async () => {
      const project = await open();
      const observed: Array<{ tag: string; hasChat: boolean; hasRpc: boolean }> = [];
      const tagged = defineProjectGroup<{ tag: string }>({
        name: "rpc-tagged",
        inject: ["project"],
        methods: {
          "content.mkdir": (_ctx, config) => () => {
            observed.push({
              tag: config.tag,
              hasChat: typeof config.chat.startDetachedRun === "function",
              hasRpc: config.rpc.methods instanceof Map,
            });
            return { ok: true };
          },
        },
      });
      const taggedChannel = defineChannel<{ tag: string }>({
        name: "tagged-channel",
        channel: "tagged",
        attach: (_ctx, config, emit) => {
          emit({ type: "tag", payload: { tag: config.tag, hasRpc: config.rpc.channels instanceof Map } });
          return () => {};
        },
      });

      const rpc = await attachProjectRpc(project.handle, {
        chatHub: hubProbe().port,
        groups: [tagged],
        channels: [taggedChannel],
        config: { tag: "t-1" },
      });

      expect(await rpc.methods.get("content.mkdir")?.handler({ projectId: "p1", path: "a" }, conn)).toEqual({
        ok: true,
      });
      expect(observed).toEqual([{ tag: "t-1", hasChat: true, hasRpc: true }]);
      const seen: unknown[] = [];
      rpc.channels.get("tagged")?.attach((event) => seen.push(event));
      expect(seen).toEqual([{ type: "tag", payload: { tag: "t-1", hasRpc: true } }]);
    });

    it("lets the fixed registry and chat starter win over same-named config keys", async () => {
      const project = await open();
      const hub = hubProbe();
      const stray = vi.fn();

      const rpc = await attachProjectRpc(project.handle, {
        chatHub: hub.port,
        groups: [echo, sender],
        config: { rpc: { methods: new Map() }, chat: { startDetachedRun: stray } },
      });
      const entry = rpc.methods.get("sessions.sendMessage");
      if (!entry) throw new Error("sessions.sendMessage missing");

      expect(
        await entry.handler({ projectId: project.handle.project.projectId, agentId: "a", sessionId: "s", content: "hi" }, conn),
      ).toEqual({ ok: true });
      expect(hub.started).toEqual([[project.handle.sessions, "a", "s", "hi"]]);
      expect(stray).not.toHaveBeenCalled();
      expect(rpc.methods.has("content.fileTree")).toBe(true);
    });

    it("rejects when a required group stays PENDING and leaves the project to the caller", async () => {
      const project = await open({ plugins: [] });

      await expect(
        attachProjectRpc(project.handle, { chatHub: hubProbe().port, groups: [echo, needsMissing] }),
      ).rejects.toThrow(/"rpc-needs-missing" is not ACTIVE after await \(state=PENDING\); it is waiting for injected services: missingService/);

      await expect(project.handle.ctx.use({ name: "still-open", apply() {} })).resolves.toBeDefined();
    });

    it("treats an optional group in PENDING as normal and lets it follow its service", async () => {
      const project = await open({ plugins: [] });
      const rpc = await attachProjectRpc(project.handle, {
        chatHub: hubProbe().port,
        groups: [echo, optionalMemory],
      });
      expect(rpc.methods.has("agents.getMemoryConfig")).toBe(false);

      const stub = project.handle.ctx.use(memoryStub);
      await stub;
      const entry = rpc.methods.get("agents.getMemoryConfig");
      if (!entry) throw new Error("optional group did not register");
      expect(await entry.handler({ projectId: "p1", id: "a1" }, conn)).toEqual({
        enabled: true,
        core: "stub",
        coreLimit: 100,
      });

      await stub.dispose();

      expect(rpc.methods.has("agents.getMemoryConfig")).toBe(false);
      expect([...rpc.methods.keys()]).toEqual(["content.fileTree"]);
    });

    it("rejects a second attach on the same project handle", async () => {
      const project = await open();
      const options = { chatHub: hubProbe().port, groups: [echo] };
      const first = await attachProjectRpc(project.handle, options);

      await expect(attachProjectRpc(project.handle, options)).rejects.toThrow(/already called for this project handle/);

      expect(first.methods.size).toBe(1);
    });

    it("empties the tables once the project fiber is disposed", async () => {
      const project = await open();
      const rpc = await attachProjectRpc(project.handle, {
        chatHub: hubProbe().port,
        groups: [echo, optionalMemory],
        channels: [busAgentSessionChannels, busTriggerChannel],
      });
      expect([rpc.methods.size, rpc.channels.size]).toEqual([2, 3]);

      await project.handle.fiber.dispose();

      expect([rpc.methods.size, rpc.channels.size]).toEqual([0, 0]);
    });
  });

  describe("attachAppRpc", () => {
    it("mounts app groups on the host ctx and spreads the shared config", async () => {
      const host = await newHost();

      const rpc = await attachAppRpc(host.ctx, {
        groups: [appInfo],
        config: { appVersion: "9.9.9" },
      });

      const entry = rpc.methods.get("connection.info");
      if (!entry) throw new Error("connection.info missing");
      expect(await entry.handler({}, conn)).toEqual({
        serverVersion: "0.0.0",
        authRequired: true,
        apiVersion: "1",
        appVersion: "9.9.9",
      });
    });

    it("mounts app channels next to the groups", async () => {
      const host = await newHost();
      const debug = defineChannel<{ sink: string }>({
        name: "debug-channel",
        channel: "debug",
        attach: (_ctx, config, emit) => {
          emit({ type: "log", payload: config.sink });
          return () => {};
        },
      });

      const rpc = await attachAppRpc(host.ctx, { groups: [appInfo], channels: [debug], config: { appVersion: "1", sink: "s" } });

      expect([...rpc.channels.keys()]).toEqual(["debug"]);
      const seen: unknown[] = [];
      rpc.channels.get("debug")?.attach((event) => seen.push(event));
      expect(seen).toEqual([{ type: "log", payload: "s" }]);
    });

    it("rejects when an app group's injected service is absent", async () => {
      const host = await newHost();

      await expect(attachAppRpc(host.ctx, { groups: [appInfo, needsSessions] })).rejects.toThrow(
        /"rpc-needs-sessions" is not ACTIVE after await \(state=PENDING\); it is waiting for injected services: sessions/,
      );
    });

    it("asserts every app-level component even when it is flagged optional", async () => {
      const host = await newHost();

      await expect(attachAppRpc(host.ctx, { groups: [appInfo], channels: [optionalChannel] })).rejects.toThrow(
        /"optional-channel" is not ACTIVE after await \(state=PENDING\); it is waiting for injected services: triggers/,
      );
    });

    it("empties the tables once the host is disposed", async () => {
      const host = await newHost();
      const rpc = await attachAppRpc(host.ctx, { groups: [appInfo], config: { appVersion: "1" } });
      expect(rpc.methods.size).toBe(1);

      await host.dispose();

      expect(rpc.methods.size).toBe(0);
    });
  });

  describe("optional / inject consistency at mount time", () => {
    const mountNames = (ctx: Context): string[] =>
      [...ctx.registry.values()].map((runtime) => runtime.name ?? "");

    it.each([
      ["project group", "project", "group", /optional rpc group "smuggled" may only inject capability services \(memory, triggers, data, mcp\); got agents/],
      ["project channel", "project", "channel", /optional rpc bus channel "smuggled" may only inject capability services \(memory, triggers, data, mcp\); got agents/],
      ["app group", "app", "group", /optional rpc group "smuggled" may only inject capability services \(memory, triggers, data, mcp\); got agents/],
      ["app channel", "app", "channel", /optional rpc bus channel "smuggled" may only inject capability services \(memory, triggers, data, mcp\); got agents/],
    ] as const)("rejects a hand-written optional %s that injects a non-capability service", async (_label, tier, kind, pattern) => {
      const apply = vi.fn();
      const smuggled = { name: "smuggled", inject: ["agents"], optional: true, apply };
      const groups: AnyRpcGroup[] = [];
      const channels: AnyRpcChannel[] = [];
      if (kind === "group") groups.push({ ...smuggled, methodSchemas: new Map() } satisfies AnyRpcGroup);
      else channels.push({ ...smuggled, channelNames: [] } satisfies AnyRpcChannel);
      const target =
        tier === "project"
          ? await open({ plugins: [] }).then((project) => ({
              ctx: project.host.ctx,
              attach: () => attachProjectRpc(project.handle, { chatHub: hubProbe().port, groups, channels }),
            }))
          : await newHost().then((host) => ({
              ctx: host.ctx,
              attach: () => attachAppRpc(host.ctx, { groups, channels }),
            }));

      await expect(target.attach()).rejects.toThrow(pattern);

      expect(apply).not.toHaveBeenCalled();
      expect(mountNames(target.ctx)).not.toContain("smuggled");
    });

    it("rejects a hand-written required group that injects a capability service, even when the service is present", async () => {
      const project = await open();
      const apply = vi.fn();
      const smuggled = { name: "smuggled", inject: ["memory"], optional: false, methodSchemas: new Map(), apply } satisfies AnyRpcGroup;

      await expect(attachProjectRpc(project.handle, { chatHub: hubProbe().port, groups: [smuggled] })).rejects.toThrow(
        /required rpc group "smuggled" must not inject capability services \(memory\): mark it optional/,
      );

      expect(apply).not.toHaveBeenCalled();
      expect(mountNames(project.host.ctx)).not.toContain("smuggled");
    });
  });

  describe("closeProject", () => {
    const wedged = (failure: Error): ProjectChatHub => ({
      startDetachedRun: async () => {},
      closeRuntime: () => {
        throw failure;
      },
    });

    it("closes the hub runtime with handle.sessions before disposing the project fiber", async () => {
      const project = await open();
      const registeredAtClose: number[] = [];
      let rpc: RpcRegistry;
      const hub = hubProbe(() => registeredAtClose.push(rpc.methods.size));
      rpc = await attachProjectRpc(project.handle, { chatHub: hub.port, groups: [echo, sender] });

      await closeProject(project.handle, hub.port);

      expect(hub.closed).toHaveLength(1);
      expect(hub.closed[0]).toBe(project.handle.sessions);
      expect(registeredAtClose).toEqual([2]);
      expect(rpc.methods.size).toBe(0);
      expect(() => project.handle.ctx.use({ name: "late", apply() {} })).toThrow(/inactive context/);
    });

    it("still disposes the project when closing the hub runtime throws, and logs the failure", async () => {
      const project = await open();
      const rpc = await attachProjectRpc(project.handle, { chatHub: hubProbe().port, groups: [echo] });
      const logged: unknown[] = [];
      const failure = new Error("hub is wedged");

      await closeProject(project.handle, wedged(failure), {
        debug: () => {},
        info: () => {},
        warn: () => {},
        error: (obj) => logged.push(obj),
      });

      expect(rpc.methods.size).toBe(0);
      expect(logged).toEqual([{ err: failure }]);
    });

    it("swallows the hub failure when no logger is given", async () => {
      const project = await open();
      const rpc = await attachProjectRpc(project.handle, { chatHub: hubProbe().port, groups: [echo] });

      await expect(closeProject(project.handle, wedged(new Error("hub is wedged")))).resolves.toBeUndefined();

      expect(rpc.methods.size).toBe(0);
    });
  });
});
