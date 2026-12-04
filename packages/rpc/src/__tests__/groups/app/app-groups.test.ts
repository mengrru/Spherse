import { afterEach, describe, expect, it } from "vitest";
import { Type } from "@sinclair/typebox";
import { rpcMethodSchemas, type MarketplaceManifestResponse } from "@spherse/contracts";
import { API_VERSION, SERVER_VERSION, type RpcProjectInfo } from "../../../context.js";
import { chatMethods } from "../../../methods/chat.js";
import { connectionMethods } from "../../../methods/connection.js";
import { settingsMethods } from "../../../methods/settings.js";
import { chatGroup } from "../../../methods/chat-group.js";
import { connectionGroup } from "../../../methods/connection-group.js";
import { settingsGlobalGroup } from "../../../methods/settings-global-group.js";
import { skillsMarketplaceGroup } from "../../../methods/skills-marketplace-group.js";
import { createModelSettingsPort, createModelSettingsStore } from "../../../model-settings/index.js";
import {
  assertDisjointMethodNames,
  defineProjectGroup,
  method,
  projectMethodIndex,
  type AnyRpcGroup,
  type RpcMethodSchema,
} from "../../../registry/index.js";
import { appHarnessPool, subscribedConn, type AppHarness } from "./app-test-support.js";

const GROUPS: readonly AnyRpcGroup[] = [chatGroup, connectionGroup, settingsGlobalGroup, skillsMarketplaceGroup];

const LEGACY_PARAMS: Record<string, unknown> = Object.fromEntries(
  Object.entries({ ...chatMethods, ...connectionMethods, ...settingsMethods }).map(([name, entry]) => [name, entry.params]),
);

const HOST_LEVEL_METHODS = [
  "chat.send",
  "chat.retry",
  "chat.withdraw",
  "chat.abort",
  "chat.resolveControlRequest",
  "connection.info",
  "connection.projects",
  "connection.projectInfo",
  "connection.capabilities",
  "settings.supportedProviders",
  "settings.imageProviders",
  "settings.getModels",
  "settings.updateModels",
  "skills.listMarketplace",
];

const SESSION = { projectId: "p1", agentId: "a1", sessionId: "s1" };
const project: RpcProjectInfo = { id: "p1", name: "alpha", rootPath: "/tmp/alpha" };
const manifest: MarketplaceManifestResponse = {
  schemaVersion: 1,
  generatedAt: "2026-12-04T00:00:00.000Z",
  skills: [],
};

function groupOf(methodName: string): AnyRpcGroup {
  const group = GROUPS.find((candidate) => candidate.methodSchemas.has(methodName));
  if (!group) throw new Error(`no host-level group declares ${methodName}`);
  return group;
}

describe("host-level base groups", () => {
  const pool = appHarnessPool();
  afterEach(() => pool.disposeAll());

  async function mountAll(): Promise<AppHarness> {
    const host = await pool.newHost();
    return pool.attach(host, {
      groups: GROUPS,
      config: {
        authRequired: false,
        appVersion: "1.2.3",
        listProjects: () => [project],
        listProjectMethods: () => [{ projectId: project.id, methods: ["agents.list"] }],
        modelSettings: createModelSettingsPort({ store: createModelSettingsStore(), models: host.models }),
        listMarketplace: async () => manifest,
      },
    });
  }

  it.each<[string, AnyRpcGroup, string[] | undefined]>([
    ["rpc-chat", chatGroup, undefined],
    ["rpc-connection", connectionGroup, undefined],
    ["rpc-settings-global", settingsGlobalGroup, ["models"]],
    ["rpc-skills-marketplace", skillsMarketplaceGroup, undefined],
  ])("%s is a required host-level group injecting %s", (name, group, inject) => {
    expect(group.name).toBe(name);
    expect(group.optional).toBe(false);
    expect(group.inject).toEqual(inject);
  });

  it.each(HOST_LEVEL_METHODS)("%s keeps the params schema of the contract map and of the legacy entry when one exists", (methodName) => {
    const params = groupOf(methodName).methodSchemas.get(methodName)?.params as RpcMethodSchema["params"];
    const mapped = (rpcMethodSchemas as Record<string, { params: unknown }>)[methodName];
    const legacy = LEGACY_PARAMS[methodName];

    expect(mapped, `no contract map entry for ${methodName}`).toBeDefined();
    expect(params).toEqual(mapped.params);
    if (legacy !== undefined) {
      expect(params, `params schema drift against the legacy entry for ${methodName}`).toEqual(legacy);
    }
  });

  it("mounts the four groups through one attachAppRpc and serves every method from one dispatcher", async () => {
    const harness = await mountAll();
    const { conn } = subscribedConn();

    expect([...harness.rpc.methods.keys()]).toEqual(HOST_LEVEL_METHODS);
    for (const methodName of HOST_LEVEL_METHODS) {
      expect(harness.rpc.methods.get(methodName)?.params).toBe(groupOf(methodName).methodSchemas.get(methodName)?.params);
    }

    expect(await harness.call("chat.retry", SESSION, conn)).toMatchObject({ ok: true, data: { ok: true } });
    expect(await harness.call("connection.info")).toMatchObject({
      ok: true,
      data: { serverVersion: SERVER_VERSION, apiVersion: API_VERSION, authRequired: false, appVersion: "1.2.3" },
    });
    expect(await harness.call("connection.projects")).toMatchObject({
      ok: true,
      data: [{ id: "p1", name: "alpha" }],
    });
    expect(await harness.call("connection.projectInfo", { projectId: "p1" })).toMatchObject({
      ok: true,
      data: { id: "p1", name: "alpha", rootPath: "/tmp/alpha" },
    });
    expect(await harness.call("connection.capabilities")).toMatchObject({
      ok: true,
      data: { app: HOST_LEVEL_METHODS, projects: [{ projectId: "p1", methods: ["agents.list"] }] },
    });
    expect(await harness.call("settings.supportedProviders")).toMatchObject({ ok: true });
    expect(await harness.call("settings.imageProviders")).toMatchObject({ ok: true });
    expect(await harness.call("settings.getModels")).toMatchObject({ ok: true });
    expect(await harness.call("skills.listMarketplace", { projectId: "p1" })).toMatchObject({ ok: true, data: manifest });
    expect(harness.resolved).toEqual([]);
  });

  it("passes assertDisjointMethodNames against an empty project-level index", async () => {
    const harness = await mountAll();

    expect(() => assertDisjointMethodNames(harness.rpc.methods, new Map())).not.toThrow();
    expect(() => assertDisjointMethodNames(harness.rpc.methods, projectMethodIndex([]))).not.toThrow();
  });

  it("lets assertDisjointMethodNames catch a project-level group that shadows a host-level method", async () => {
    const harness = await mountAll();
    const projectMethods = projectMethodIndex([
      defineProjectGroup({ name: "rpc-clash", methods: { "chat.retry": method(Type.Object({}), () => () => "x") } }),
    ]);

    expect(() => assertDisjointMethodNames(harness.rpc.methods, projectMethods)).toThrow(
      /Rpc methods declared at both app and project level: chat\.retry/,
    );
  });

  it("answers a method unknown at both tiers with -32601", async () => {
    const harness = await mountAll();

    expect(await harness.call("nope.call", { projectId: "p1" })).toEqual({
      type: "result",
      id: 1,
      ok: false,
      error: { code: -32601, message: "Method not found: nope.call" },
    });
  });

  it("empties the method table once the host is disposed", async () => {
    const harness = await mountAll();
    expect(harness.rpc.methods.size).toBe(HOST_LEVEL_METHODS.length);

    await harness.host.dispose();

    expect(harness.rpc.methods.size).toBe(0);
  });
});
