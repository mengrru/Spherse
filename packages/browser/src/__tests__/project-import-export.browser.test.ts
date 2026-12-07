import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "../worker/polyfills.js";
import { strToU8, zipSync } from "fflate";
import {
  PROJECT_ZIP_ERROR_CODES,
  RpcErrorCode,
  type RpcClientFrame,
  type RpcServerFrame,
} from "@spherse/contracts";
import { RpcClient, type RpcTransport } from "@spherse/rpc";
import type { RpcLogger } from "@spherse/rpc/host";
import { exportBrowserProjectZip } from "../project-export.js";
import { BrowserRpcApp } from "../worker/rpc-app.js";

class MessagePortTransport implements RpcTransport {
  private readonly frameHandlers = new Set<(frame: RpcServerFrame) => void>();
  private readonly closedHandlers = new Set<() => void>();
  connected = false;

  constructor(private readonly port: MessagePort) {}

  async connect(): Promise<void> {
    if (!this.connected) {
      this.port.onmessage = (ev: MessageEvent) => {
        if (typeof ev.data !== "string") return;
        let frame: RpcServerFrame;
        try {
          frame = JSON.parse(ev.data) as RpcServerFrame;
        } catch {
          return;
        }
        for (const handler of this.frameHandlers) handler(frame);
      };
      this.connected = true;
    }
  }

  send(frame: RpcClientFrame): void {
    this.port.postMessage(frame);
  }

  onFrame(handler: (frame: RpcServerFrame) => void): () => void {
    this.frameHandlers.add(handler);
    return () => this.frameHandlers.delete(handler);
  }

  onClosed(handler: () => void): () => void {
    this.closedHandlers.add(handler);
    return () => this.closedHandlers.delete(handler);
  }

  close(): void {
    this.port.close();
    this.connected = false;
    for (const handler of this.closedHandlers) handler();
  }
}

const silentLogger: RpcLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
};

async function clearOpfs(): Promise<void> {
  const root = await navigator.storage.getDirectory();
  for await (const [name] of root as unknown as AsyncIterable<[string, FileSystemHandle]>) {
    await root.removeEntry(name, { recursive: true }).catch(() => {});
  }
}

async function listOpfsProjectDirs(): Promise<string[]> {
  try {
    const root = await navigator.storage.getDirectory();
    const projects = await root.getDirectoryHandle("projects", { create: false });
    const dirs: string[] = [];
    for await (const [name, handle] of projects as unknown as AsyncIterable<[string, FileSystemHandle]>) {
      if (handle.kind === "directory") dirs.push(name);
    }
    return dirs.sort();
  } catch {
    return [];
  }
}

describe("Browser project zip import and export (OPFS + real runtime)", () => {
  let app: BrowserRpcApp;
  let client: RpcClient;
  let transport: MessagePortTransport;

  beforeEach(async () => {
    await clearOpfs();
    app = await BrowserRpcApp.create({ logger: silentLogger });
    const channel = new MessageChannel();
    app.attachPort(channel.port1);
    transport = new MessagePortTransport(channel.port2);
    client = new RpcClient(transport);
    await client.connect();
  });

  afterEach(async () => {
    client?.dispose();
    transport?.close();
    await app?.registry.removeAll();
    await clearOpfs();
  });

  it("exports a project with chat sessions, memory, and files, then re-imports losslessly with deduped name", async () => {
    const { projectId } = await client.call<{ projectId: string }>("browser.createProject", {
      name: "我的魔法世界",
    });

    await client.call("content.save", {
      projectId,
      path: "notes/魔法笔记.md",
      content: "# 霍格沃茨\n你好世界",
    });

    const createdAgent = await client.call<{ ok: boolean; id: string }>("agents.create", {
      projectId,
      slugBase: "wizard",
      content: "---\nname: 巫师\nmemory:\n  enabled: true\n---\n\n我是巫师。",
    });
    const agentId = createdAgent.id;

    await client.call("agents.updateMemoryConfig", {
      projectId,
      id: agentId,
      enabled: true,
      core: "用户喜欢奇幻世界",
    });

    const record = app.registry.get(projectId)!;
    const agentStore = record.handle.agents.get(agentId)!;
    const memoryStore = await record.handle.ctx.get("memory")!.store(agentId);
    await memoryStore.save("猫头鹰叫海德薇", ["pet"]);

    const { sessionId } = await client.call<{ sessionId: string }>("sessions.create", {
      projectId,
      agentId,
      title: "初次对话",
    });
    await agentStore.sessions.appendEvents(
      sessionId,
      [
        { type: "turn/start", seq: 0, time: 1700000000001, data: {} },
        {
          type: "user/message",
          seq: 1,
          time: 1700000000002,
          data: {
            message: { role: "user", content: [{ type: "text", text: "你好巫师" }], timestamp: 1700000000002 },
          },
        },
        {
          type: "assistant/message",
          seq: 2,
          time: 1700000000003,
          data: {
            message: {
              role: "assistant",
              content: [{ type: "text", text: "欢迎来到魔法世界！" }],
              api: "openai-completions",
              provider: "openai",
              model: "gpt-4o",
              usage: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 30, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
              stopReason: "stop",
              timestamp: 1700000000003,
            },
          },
        },
        { type: "turn/end", seq: 3, time: 1700000000004, data: { reason: "completed" } },
      ],
      1,
    );

    const exported = await exportBrowserProjectZip(projectId, (id) =>
      client.call<{ id: string; name: string; rootPath: string }>("connection.projectInfo", { projectId: id }),
    );
    expect(exported.filename).toBe("我的魔法世界.zip");
    expect(exported.blob.type).toBe("application/zip");
    expect(exported.blob.size).toBeGreaterThan(0);

    const imported = await client.call<{ projectId: string; projectRoot: string; name: string }>(
      "browser.importProject",
      { file: new File([exported.blob], exported.filename, { type: "application/zip" }) },
    );

    expect(imported.projectId).not.toBe(projectId);
    expect(imported.name).toBe("我的魔法世界-2");
    expect(imported.projectRoot).not.toBe(record.handle.project.rootPath);

    const importedRecord = app.registry.get(imported.projectId)!;
    expect(importedRecord.handle.project.config.get().name).toBe("我的魔法世界-2");

    const note = await client.call<{ content: string }>("content.read", {
      projectId: imported.projectId,
      path: "notes/魔法笔记.md",
    });
    expect(note.content).toBe("# 霍格沃茨\n你好世界");

    const agents = await client.call<Array<{ id: string; name: string }>>("agents.list", {
      projectId: imported.projectId,
    });
    const importedAgent = agents.find((a) => a.name === "巫师");
    expect(importedAgent).toBeDefined();

    const memoryCfg = await client.call<{ enabled: boolean; core: string }>("agents.getMemoryConfig", {
      projectId: imported.projectId,
      id: importedAgent!.id,
    });
    expect(memoryCfg.core).toBe("用户喜欢奇幻世界");

    const memoryEntries = await client.call<{ entries: Array<{ content: string }> }>(
      "agents.listMemoryEntries",
      { projectId: imported.projectId, id: importedAgent!.id },
    );
    expect(memoryEntries.entries.map((e) => e.content)).toContain("猫头鹰叫海德薇");

    const sessions = await client.call<Array<{ id: string; title?: string }>>("sessions.listByAgent", {
      projectId: imported.projectId,
      agentId: importedAgent!.id,
    });
    expect(sessions.some((s) => s.id === sessionId && s.title === "初次对话")).toBe(true);

    const messages = await client.call<Array<{ role: string }>>("sessions.messages", {
      projectId: imported.projectId,
      agentId: importedAgent!.id,
      sessionId,
    });
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("handles Chinese names without false -2 suffix, flat zips, macOS junk, invalid project.yaml id, and legacy sqlite skip", async () => {
    await client.call<{ projectId: string }>("browser.createProject", { name: "我的世界" });

    const macZipBytes = zipSync({
      "另一个世界/": new Uint8Array(0),
      "另一个世界/.spherse/project.yaml": strToU8("id: bad:id/with/../slashes\nname: 另一个世界\ncreated: 1\n"),
      "另一个世界/.spherse/agents/w-123456/profile.md": strToU8("---\nname: W\n---\nHi\n"),
      "另一个世界/.spherse/agents/w-123456/sessions.db": strToU8("legacy-sqlite"),
      "另一个世界/.spherse/agents/w-123456/memory/memory.db": strToU8("legacy-memory"),
      "另一个世界/.DS_Store": strToU8("junk"),
      "__MACOSX/另一个世界/._profile.md": strToU8("junk"),
      "另一个世界/readme.md": strToU8("ok"),
    });

    const res = await client.call<{ projectId: string; projectRoot: string; name: string }>(
      "browser.importProject",
      { file: new File([new Uint8Array(macZipBytes)], "other.zip", { type: "application/zip" }) },
    );
    expect(res.name).toBe("另一个世界");
    expect(res.projectId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(res.projectRoot).toBe("/projects/project-2");
    const rec = app.registry.get(res.projectId)!;
    expect(await rec.handle.project.fsPort.stat(".spherse/agents/w-123456/sessions.db")).toBeNull();
    expect(await rec.handle.project.fsPort.stat(".spherse/agents/w-123456/memory/memory.db")).toBeNull();

    const flatBytes = zipSync({
      ".spherse/project.yaml": strToU8("id: __global__\ncreated: 1\n"),
      "index.html": strToU8("<h1>Flat</h1>"),
    });
    const flatRes = await client.call<{ projectId: string; projectRoot: string; name: string }>(
      "browser.importProject",
      { file: new File([new Uint8Array(flatBytes)], "平铺归档.zip", { type: "application/zip" }) },
    );
    expect(flatRes.name).toBe("平铺归档");
    expect(flatRes.projectId).not.toBe("__global__");
  });

  it("strictly rejects zips without .spherse/project.yaml and leaves no orphan OPFS dirs", async () => {
    const dirsBefore = await listOpfsProjectDirs();
    const skillZip = zipSync({
      "my-skill/SKILL.md": strToU8("---\nname: my-skill\n---\n"),
    });

    await expect(
      client.call("browser.importProject", {
        file: new File([new Uint8Array(skillZip)], "my-skill.zip", { type: "application/zip" }),
      }),
    ).rejects.toMatchObject({
      code: RpcErrorCode.InvalidParams,
      data: { code: PROJECT_ZIP_ERROR_CODES.MISSING_PROJECT_CONFIG },
    });

    expect(await listOpfsProjectDirs()).toEqual(dirsBefore);
  });

  it("rejects invalid or out-of-scope export rootPaths and missing OPFS dirs without creating directories", async () => {
    const dirsBefore = await listOpfsProjectDirs();

    for (const badRoot of [
      "/projects/../escape",
      "/projects/a\\b",
      "/projects/",
      "/projects/a/nested",
      "/other/world",
    ]) {
      await expect(
        exportBrowserProjectZip("p1", async () => ({ name: "Bad", rootPath: badRoot })),
      ).rejects.toThrow();
    }

    await expect(
      exportBrowserProjectZip("missing-id", async () => ({
        name: "Missing",
        rootPath: "/projects/does-not-exist",
      })),
    ).rejects.toThrow();

    expect(await listOpfsProjectDirs()).toEqual(dirsBefore);
  });
});
