import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentHost, type AgentHost, type Logger } from "@spherse/core";
import { createRunConfigFanout } from "@spherse/rpc/model-settings";
import { projectMethodIndex, type ProjectChatHub } from "@spherse/rpc/registry";
import { ProjectRegistry } from "../registry.js";
import { projectRpcChannels, projectRpcConfig, projectRpcGroups } from "../rpc/groups.js";
import { silentLogger } from "./rpc-test-support.js";

describe("ProjectRegistry over a real core project", () => {
  let host: AgentHost;
  let root: string;
  let registry: ProjectRegistry;
  let chatHub: ProjectChatHub;
  let fanout: ReturnType<typeof createRunConfigFanout>;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-registry-contract-"));
    host = await createAgentHost();
    chatHub = { startDetachedRun: vi.fn(), closeRuntime: vi.fn() };
    let projects: ProjectRegistry;
    fanout = createRunConfigFanout({ listProjects: () => projects.records().map((record) => record.handle) });
    registry = projects = new ProjectRegistry(silentLogger as unknown as Logger, {
      host: host.ctx,
      chatHub,
      fanout,
      groups: projectRpcGroups,
      channels: projectRpcChannels,
      config: projectRpcConfig,
    });
  });

  afterEach(async () => {
    await registry.removeAll();
    await host.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("register opens the project, attaches the rpc groups and exposes the record", async () => {
    const record = await registry.register(root);

    expect(record).toBe(registry.get(record.projectId));
    expect(record.handle.project.rootPath).toBe(path.resolve(root));
    expect(record.rpc.methods.size).toBe(projectMethodIndex(projectRpcGroups).size);
    expect([...record.rpc.channels.keys()]).toEqual(["agent", "session", "trigger", "fs-watch"]);
    expect(registry.getInfo(record.projectId)).toEqual({
      id: record.projectId,
      name: path.basename(path.resolve(root)),
      rootPath: path.resolve(root),
    });
  });

  it("register is idempotent for the same root and refreshes lastOpened", async () => {
    const first = await registry.register(root, { lastOpened: "2026-01-01T00:00:00.000Z" });
    const second = await registry.register(root, { lastOpened: "2026-02-01T00:00:00.000Z" });

    expect(second).toBe(first);
    expect(registry.list()).toEqual([first.projectId]);
    expect(registry.getInfo(first.projectId)?.lastOpened).toBe("2026-02-01T00:00:00.000Z");
  });

  it("updates open projects and new projects with the run config recorded by the fanout", async () => {
    const open = await registry.register(root);
    expect(open.handle.sessions.runConfig.current()).toEqual({});

    fanout.onRunConfigChange({ defaultModel: "demo/m1", sampling: { temperature: 0.3 }, thinkingLevel: "low" });
    expect(open.handle.sessions.runConfig.current()).toEqual({
      defaultModel: "demo/m1",
      sampling: { temperature: 0.3 },
      thinkingLevel: "low",
    });

    const other = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-registry-contract-"));
    const later = await registry.register(other);
    expect(later.handle.sessions.runConfig.current()).toEqual({
      defaultModel: "demo/m1",
      sampling: { temperature: 0.3 },
      thinkingLevel: "low",
    });
  });

  it("remove closes the hub runtime with handle.sessions and empties the project's rpc tables", async () => {
    const record = await registry.register(root);

    await registry.remove(record.projectId);

    expect(chatHub.closeRuntime).toHaveBeenCalledWith(record.handle.sessions);
    expect(record.rpc.methods.size).toBe(0);
    expect(record.rpc.channels.size).toBe(0);
    expect(registry.get(record.projectId)).toBeUndefined();
  });

  it("removeAll closes every registered project", async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-registry-contract-"));
    try {
      const first = await registry.register(root);
      const second = await registry.register(other);

      await registry.removeAll();

      expect(chatHub.closeRuntime).toHaveBeenCalledWith(first.handle.sessions);
      expect(chatHub.closeRuntime).toHaveBeenCalledWith(second.handle.sessions);
      expect(registry.list()).toEqual([]);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });
});
