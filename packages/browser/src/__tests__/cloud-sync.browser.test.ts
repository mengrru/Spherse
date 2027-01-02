import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "../worker/polyfills.js";
import { busScope, type RpcEventFrame } from "@spherse/contracts";
import { createTypedRpcClient, RpcClient } from "@spherse/rpc";
import type { RpcLogger } from "@spherse/rpc/host";
import { SpaceSyncEngine } from "@spherse/sync";
import {
  FakeCloudSyncServer,
  MemoryFsPort,
  MemorySyncStateStore,
  SimplePathMutex,
} from "@spherse/sync/testing";
import { BrowserRpcApp } from "../worker/rpc-app.js";
import { MessagePortTransport } from "./worker-rpc-test-support.js";

const silentLogger: RpcLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

async function wipeOpfs(): Promise<void> {
  const root = await navigator.storage.getDirectory();
  for (const name of [
    "spherse-registry.json",
    "spherse-model-settings.json",
    "spherse-sync",
    "projects",
  ]) {
    try {
      await root.removeEntry(name, { recursive: true });
    } catch {
      void 0;
    }
  }
}

async function connectApp(app: BrowserRpcApp): Promise<{
  client: RpcClient;
  typed: ReturnType<typeof createTypedRpcClient>;
}> {
  const channel = new MessageChannel();
  app.attachPort(channel.port1);
  const client = new RpcClient(new MessagePortTransport(channel.port2));
  await client.connect();
  return { client, typed: createTypedRpcClient(client) };
}

describe("BrowserRpcApp cloud sync integration (real OPFS + core + sync engine)", () => {
  const apps: BrowserRpcApp[] = [];

  beforeEach(async () => {
    await wipeOpfs();
  });

  afterEach(async () => {
    for (const app of apps.splice(0)) {
      await app.dispose();
    }
    await wipeOpfs();
  });

  it("omits sync RPC capabilities when cloud sync is not configured", async () => {
    const app = await BrowserRpcApp.create({ logger: silentLogger });
    apps.push(app);
    const { client, typed } = await connectApp(app);
    const { projectId } = await typed.call("browser.createProject", { name: "Offline Space" });
    const caps = await typed.call("connection.capabilities");
    expect(caps.app).not.toContain("sync.listCloudSpaces");
    const projectCaps = caps.projects.find((p) => p.projectId === projectId);
    expect(projectCaps?.methods).not.toContain("sync.getStatus");
    client.dispose();
  });

  it("syncs end-to-end across OPFS project, emits bus events, hot-reloads core state, pulls cloud spaces atomically, and cleans up on delete", async () => {
    const server = new FakeCloudSyncServer();
    const app = await BrowserRpcApp.create({
      logger: silentLogger,
      cloudSyncClient: server.createClient(),
      syncDebounceMs: 60_000,
      syncPollIntervalMs: 0,
    });
    apps.push(app);
    const { client, typed } = await connectApp(app);

    const { projectId } = await typed.call("browser.createProject", { name: "Browser World" });
    const caps = await typed.call("connection.capabilities");
    expect(caps.app).toEqual(
      expect.arrayContaining(["sync.listCloudSpaces", "sync.pullCloudSpace", "sync.onForegroundResume"]),
    );
    expect(caps.projects.find((p) => p.projectId === projectId)?.methods).toEqual(
      expect.arrayContaining(["sync.getStatus", "sync.enable", "sync.syncNow", "sync.resolveConflict"]),
    );

    const syncScope = busScope(projectId, "sync");
    const busEvents: RpcEventFrame[] = [];
    const unsubBus = client.onEvent(syncScope, (event) => {
      busEvents.push(event);
    });
    await client.subscribe(syncScope);

    await typed.call("content.save", { projectId, path: "notes/hello.md", content: "from browser" });
    const enabled = await typed.call("sync.enable", { projectId });
    expect(enabled.pushed).toContain("notes/hello.md");
    expect(enabled.pushed).toContain(".spherse/project.yaml");

    const status = await typed.call("sync.getStatus", { projectId });
    expect(status.phase).toBe("idle");
    expect(status.cloudSpaceId).toBeTruthy();
    const cloudSpaceId = status.cloudSpaceId!;

    const listed = await typed.call("sync.listCloudSpaces");
    expect(listed.spaces).toHaveLength(1);
    expect(listed.boundProjects[cloudSpaceId]).toBe(projectId);

    const peerFs = new MemoryFsPort({ atomicRename: true });
    const peerEngine = new SpaceSyncEngine({
      fsPort: peerFs,
      fileWriteMutex: new SimplePathMutex(),
      stateStore: new MemorySyncStateStore(),
      cloudClient: server.createClient(),
      reloadHooks: { getLocalProjectId: () => "peer0001", getProjectName: () => "Browser World" },
    });
    await peerEngine.bindExistingSpace(cloudSpaceId);
    expect(await peerFs.readFile("notes/hello.md")).toBe("from browser");

    await peerFs.writeFile(".spherse/project.yaml", "id: peer0001\nname: Renamed From Peer\ncreated: 1\n");
    await peerFs.writeFile(
      ".spherse/agents/remote-bot/profile.md",
      "---\nid: bot-remote\nname: Remote Bot\ncreatedAt: 100\nmemory:\n  enabled: true\n---\nHi",
    );
    await peerFs.writeFile(".spherse/agents/remote-bot/memory/core.md", "remote core memory");
    await peerEngine.syncNow();

    await typed.call("settings.syncCloudAuth", { authenticated: true });
    await typed.call("sync.onForegroundResume");

    const info = await typed.call("settings.getBasicInfo", { projectId });
    expect(info.name).toBe("Renamed From Peer");
    const agents = await typed.call("agents.list", { projectId });
    expect(agents.some((a) => a.id === "bot-remote" && a.name === "Remote Bot")).toBe(true);
    const mem = await typed.call("agents.getMemoryConfig", { projectId, id: "bot-remote" });
    expect(mem.core).toBe("remote core memory");
    expect(busEvents.some((e) => e.event === "status")).toBe(true);
    expect(busEvents.some((e) => e.event === "pulled")).toBe(true);

    const peerFs2 = new MemoryFsPort({ atomicRename: true });
    await peerFs2.writeFile(".spherse/project.yaml", "id: peer0002\nname: Cloud Only Space\ncreated: 1\n");
    await peerFs2.writeFile("readme.md", "pulled from cloud");
    const peerEngine2 = new SpaceSyncEngine({
      fsPort: peerFs2,
      fileWriteMutex: new SimplePathMutex(),
      stateStore: new MemorySyncStateStore(),
      cloudClient: server.createClient(),
      reloadHooks: { getLocalProjectId: () => "peer0002", getProjectName: () => "Cloud Only Space" },
    });
    await peerEngine2.bindNewSpace("Cloud Only Space");
    const cloudOnlySpaceId = peerEngine2.getStatus().cloudSpaceId!;

    const pulled = await typed.call("sync.pullCloudSpace", { cloudSpaceId: cloudOnlySpaceId });
    expect(pulled.name).toBe("Cloud Only Space");
    expect(pulled.projectId).not.toBe("peer0002");
    expect(pulled.projectId).not.toBe(projectId);
    const pulledContent = await typed.call("content.read", {
      projectId: pulled.projectId,
      path: "readme.md",
    });
    expect(pulledContent.content).toBe("pulled from cloud");

    const pulledAgain = await typed.call("sync.pullCloudSpace", { cloudSpaceId: cloudOnlySpaceId });
    expect(pulledAgain.projectId).toBe(pulled.projectId);

    await expect(
      typed.call("sync.pullCloudSpace", { cloudSpaceId: "non-existent-space" }),
    ).rejects.toThrow();
    const projectsAfterFail = await typed.call("connection.projects");
    expect(projectsAfterFail).toHaveLength(2);

    const dirNameToDelete = app.registry.get(projectId)!.entry.dirName;
    await typed.call("browser.deleteProject", { projectId });
    const root = await navigator.storage.getDirectory();
    const syncDir = await root.getDirectoryHandle("spherse-sync");
    let slotExists = true;
    try {
      await syncDir.getFileHandle(`${dirNameToDelete}.a.json`);
    } catch {
      slotExists = false;
    }
    expect(slotExists).toBe(false);

    unsubBus();
    client.unsubscribe(syncScope);
    client.dispose();
  });
});
