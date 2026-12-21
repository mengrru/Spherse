import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "../worker/polyfills.js";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  PROJECT_ZIP_ERROR_CODES,
  RpcErrorCode,
  type RpcClientFrame,
  type RpcServerFrame,
} from "@spherse/contracts";
import { RpcClient, type RpcTransport } from "@spherse/rpc";
import type { RpcLogger } from "@spherse/rpc/host";
import { buildProjectExportFilename, exportBrowserProjectZip } from "../project-export.js";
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

const TEST_CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let crc = i;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

function testCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    crc = TEST_CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildLegacyFlagZeroZip(entries: ReadonlyArray<{ nameBytes: Uint8Array; data?: Uint8Array }>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const data = entry.data ?? new Uint8Array(0);
    const crc = testCrc32(data);
    const lfh = new Uint8Array(30 + entry.nameBytes.byteLength + data.byteLength);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.byteLength, true);
    lv.setUint32(22, data.byteLength, true);
    lv.setUint16(26, entry.nameBytes.byteLength, true);
    lfh.set(entry.nameBytes, 30);
    lfh.set(data, 30 + entry.nameBytes.byteLength);
    localParts.push(lfh);

    const cdh = new Uint8Array(46 + entry.nameBytes.byteLength);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 0x0314, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.byteLength, true);
    cv.setUint32(24, data.byteLength, true);
    cv.setUint16(28, entry.nameBytes.byteLength, true);
    cv.setUint32(42, localOffset, true);
    cdh.set(entry.nameBytes, 46);
    cdParts.push(cdh);

    localOffset += lfh.byteLength;
  }

  const cdSize = cdParts.reduce((sum, part) => sum + part.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, localOffset, true);

  const out = new Uint8Array(localOffset + cdSize + eocd.byteLength);
  let offset = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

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
    expect(exported.filename).toBe("spherse项目备份-我的魔法世界.zip");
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

  it("exports template mode without personal data or MCP credentials and enforces 255-byte download filenames", async () => {
    const { projectId } = await client.call<{ projectId: string }>("browser.createProject", {
      name: "可分享世界",
    });
    await client.call("content.save", {
      projectId,
      path: "notes/guide.md",
      content: "# Guide",
    });
    const createdAgent = await client.call<{ ok: boolean; id: string }>("agents.create", {
      projectId,
      slugBase: "guide-bot",
      content: "---\nname: 向导\nmemory:\n  enabled: true\n---\n\n我是向导。",
    });
    const agentId = createdAgent.id;

    await client.call("agents.updateMemoryConfig", {
      projectId,
      id: agentId,
      enabled: true,
      core: "私人核心记忆",
    });
    const record = app.registry.get(projectId)!;
    const relAgentDir = record.handle.agents.get(agentId)!.getRelAgentDir();
    const memoryStore = await record.handle.ctx.get("memory")!.store(agentId);
    await memoryStore.save("私人长期记忆", ["private"]);

    const { sessionId } = await client.call<{ sessionId: string }>("sessions.create", {
      projectId,
      agentId,
      title: "私人聊天",
    });
    await record.handle.agents.get(agentId)!.sessions.appendEvents(
      sessionId,
      [
        { type: "turn/start", seq: 0, time: 1700000000001, data: {} },
        {
          type: "user/message",
          seq: 1,
          time: 1700000000002,
          data: { message: { role: "user", content: [{ type: "text", text: "秘密消息" }], timestamp: 1700000000002 } },
        },
        { type: "turn/end", seq: 2, time: 1700000000003, data: { reason: "completed" } },
      ],
      1,
    );

    await record.handle.project.fsPort.writeFile(
      `${relAgentDir}/mcp.json`,
      JSON.stringify({ servers: [{ id: "s1", name: "Secret", enabled: true, transport: "http", url: "https://mcp.local", headers: { Authorization: "Bearer secret" } }] }),
    );
    await record.handle.project.fsPort.mkdirp(`${relAgentDir}/triggers`);
    await record.handle.project.fsPort.writeFile(`${relAgentDir}/triggers/index.yml`, "[]\n");
    await record.handle.project.fsPort.writeFile(`${relAgentDir}/triggers/logs.jsonl`, '{"triggerId":"t1"}\n');
    await record.handle.project.fsPort.mkdirp(".spherse/attachments");
    await record.handle.project.fsPort.writeBinaryFile(".spherse/attachments/photo.png", new Uint8Array([1, 2, 3]));
    await record.handle.project.fsPort.mkdirp(".spherse/generated-images");
    await record.handle.project.fsPort.writeBinaryFile(".spherse/generated-images/img.png", new Uint8Array([4, 5, 6]));

    const exported = await exportBrowserProjectZip(
      projectId,
      (id) => client.call<{ id: string; name: string; rootPath: string }>("connection.projectInfo", { projectId: id }),
      { mode: "template" },
    );
    expect(exported.filename).toBe("spherse项目备份-可分享世界-template.zip");

    const imported = await client.call<{ projectId: string; projectRoot: string; name: string }>(
      "browser.importProject",
      { file: new File([exported.blob], exported.filename, { type: "application/zip" }) },
    );
    expect(imported.name).toBe("可分享世界-2");

    const note = await client.call<{ content: string }>("content.read", {
      projectId: imported.projectId,
      path: "notes/guide.md",
    });
    expect(note.content).toBe("# Guide");

    const importedRecord = app.registry.get(imported.projectId)!;
    const importedAgents = await client.call<Array<{ id: string; name: string }>>("agents.list", {
      projectId: imported.projectId,
    });
    const importedAgent = importedAgents.find((a) => a.name === "向导")!;
    expect(importedAgent).toBeDefined();
    const importedAgentDir = importedRecord.handle.agents.get(importedAgent.id)!.getRelAgentDir();

    expect(await importedRecord.handle.project.fsPort.stat(`${importedAgentDir}/mcp.json`)).toBeNull();
    expect(await importedRecord.handle.project.fsPort.stat(`${importedAgentDir}/triggers/logs.jsonl`)).toBeNull();
    expect(await importedRecord.handle.project.fsPort.stat(`${importedAgentDir}/triggers/index.yml`)).not.toBeNull();
    expect(await importedRecord.handle.project.fsPort.stat(".spherse/attachments/photo.png")).toBeNull();
    expect(await importedRecord.handle.project.fsPort.stat(".spherse/generated-images/img.png")).toBeNull();

    const importedSessions = await client.call<Array<{ id: string }>>("sessions.listByAgent", {
      projectId: imported.projectId,
      agentId: importedAgent.id,
    });
    expect(importedSessions).toEqual([]);
    const importedMemory = await client.call<{ core: string }>("agents.getMemoryConfig", {
      projectId: imported.projectId,
      id: importedAgent.id,
    });
    expect(importedMemory.core).toBe("");
    const importedEntries = await client.call<{ entries: unknown[] }>("agents.listMemoryEntries", {
      projectId: imported.projectId,
      id: importedAgent.id,
    });
    expect(importedEntries.entries).toEqual([]);

    const longCjk = "世".repeat(80);
    const fullLong = buildProjectExportFilename(longCjk, "full");
    const tplLong = buildProjectExportFilename(longCjk, "template");
    expect(new TextEncoder().encode(fullLong).byteLength).toBeLessThanOrEqual(255);
    expect(new TextEncoder().encode(tplLong).byteLength).toBeLessThanOrEqual(255);
    expect(fullLong.startsWith("spherse项目备份-")).toBe(true);
    expect(fullLong.endsWith(".zip")).toBe(true);
    expect(tplLong.startsWith("spherse项目备份-")).toBe(true);
    expect(tplLong.endsWith("-template.zip")).toBe(true);

    const longEmoji = "🪄".repeat(70);
    const emojiTpl = buildProjectExportFilename(longEmoji, "template");
    expect(new TextEncoder().encode(emojiTpl).byteLength).toBeLessThanOrEqual(255);
    expect(emojiTpl).toMatch(/^spherse项目备份-🪄+-template\.zip$/u);

    const trailingDotsAfterTrim = `${"a".repeat(220)} ...extra`;
    expect(buildProjectExportFilename(trailingDotsAfterTrim, "template")).toBe(
      `spherse项目备份-${"a".repeat(220)}-template.zip`,
    );
    expect(buildProjectExportFilename("   ...", "full")).toBe("spherse项目备份-project.zip");
    expect(buildProjectExportFilename("", "template")).toBe("spherse项目备份-project-template.zip");
  });

  it("imports desktop zip with mcp.json without mounting mcpPlugin or exposing MCP capabilities", async () => {
    const zipBytes = zipSync({
      "desktop-proj/.spherse/project.yaml": strToU8("id: mcpimp01\nname: DesktopMCP\ncreated: 1\n"),
      "desktop-proj/.spherse/agents/a-123456/profile.md": strToU8("---\nname: Bot\n---\nHi\n"),
      "desktop-proj/.spherse/agents/a-123456/mcp.json": strToU8(
        JSON.stringify({ servers: [{ id: "1", name: "Local", enabled: true, transport: "http", url: "http://127.0.0.1:9999/mcp" }] }),
      ),
    });

    const imported = await client.call<{ projectId: string }>("browser.importProject", {
      file: new File([new Uint8Array(zipBytes)], "desktop-proj.zip", { type: "application/zip" }),
    });
    const record = app.registry.get(imported.projectId)!;
    expect(record.handle.ctx.get("mcp")).toBeUndefined();
    const caps = await client.call<{ projects: Array<{ projectId: string; methods: string[] }> }>(
      "connection.capabilities",
    );
    const projectCaps = caps.projects.find((p) => p.projectId === imported.projectId)!;
    expect(projectCaps.methods).not.toContain("agents.getMcp");
    expect(projectCaps.methods).not.toContain("agents.updateMcp");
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

  it("imports macOS UTF-8 (no bit 11, NFD) and Windows GBK (no bit 11) project zips into OPFS without mojibake", async () => {
    const macZipBytes = buildLegacyFlagZeroZip([
      { nameBytes: strToU8("discrete-example-main/") },
      {
        nameBytes: strToU8("discrete-example-main/.spherse/project.yaml"),
        data: strToU8("id: maczip01\nname: 离散样本\ncreated: 1\n"),
      },
      { nameBytes: strToU8("discrete-example-main/故事碎片/") },
      {
        nameBytes: strToU8("discrete-example-main/故事碎片/0001-隔窗的瞬时频率.md"),
        data: strToU8("# 隔窗的瞬时频率"),
      },
      {
        nameBytes: strToU8("discrete-example-main/cafe\u0301.md"),
        data: strToU8("nfc normalized"),
      },
      {
        nameBytes: strToU8("__MACOSX/discrete-example-main/故事碎片/._0001-隔窗的瞬时频率.md"),
        data: strToU8("junk"),
      },
    ]);

    const macRes = await client.call<{ projectId: string; projectRoot: string; name: string }>(
      "browser.importProject",
      { file: new File([new Uint8Array(macZipBytes)], "discrete-example-main 2.zip", { type: "application/zip" }) },
    );
    expect(macRes.name).toBe("离散样本");

    const macStory = await client.call<{ content: string }>("content.read", {
      projectId: macRes.projectId,
      path: "故事碎片/0001-隔窗的瞬时频率.md",
    });
    expect(macStory.content).toBe("# 隔窗的瞬时频率");

    const macCafe = await client.call<{ content: string }>("content.read", {
      projectId: macRes.projectId,
      path: "café.md",
    });
    expect(macCafe.content).toBe("nfc normalized");

    const winGbkZipBytes = buildLegacyFlagZeroZip([
      { nameBytes: hexToBytes("cfeec4bf2f") },
      {
        nameBytes: hexToBytes("cfeec4bf2f2e737068657273652f70726f6a6563742e79616d6c"),
        data: strToU8("id: winzip01\nname: 视窗归档\ncreated: 1\n"),
      },
      {
        nameBytes: hexToBytes("cfeec4bf5cb9cacac2cbe9c6ac5c303030312db8f4b4b0b5c4cbb2cab1c6b5c2ca2e6d64"),
        data: strToU8("gbk story"),
      },
      {
        nameBytes: hexToBytes("cfeec4bf5c9c5ccbae5cb1cabcc72e6d64"),
        data: strToU8("gbk 5c trail"),
      },
    ]);

    const winRes = await client.call<{ projectId: string; projectRoot: string; name: string }>(
      "browser.importProject",
      { file: new File([new Uint8Array(winGbkZipBytes)], "win-gbk.zip", { type: "application/zip" }) },
    );
    expect(winRes.name).toBe("视窗归档");

    const winStory = await client.call<{ content: string }>("content.read", {
      projectId: winRes.projectId,
      path: "故事碎片/0001-隔窗的瞬时频率.md",
    });
    expect(winStory.content).toBe("gbk story");

    const winShallow = await client.call<{ content: string }>("content.read", {
      projectId: winRes.projectId,
      path: "淺水/笔记.md",
    });
    expect(winShallow.content).toBe("gbk 5c trail");

    const flatNfdZip = buildLegacyFlagZeroZip([
      {
        nameBytes: strToU8(".spherse/project.yaml"),
        data: strToU8("id: nfdflat1\ncreated: 1\n"),
      },
      { nameBytes: strToU8("note.md"), data: strToU8("hi") },
    ]);
    const firstNfd = await client.call<{ projectId: string; name: string }>("browser.importProject", {
      file: new File([new Uint8Array(flatNfdZip)], "cafe\u0301.zip", { type: "application/zip" }),
    });
    expect(firstNfd.name).toBe("café");
    expect(firstNfd.name).toBe(firstNfd.name.normalize("NFC"));

    const secondNfd = await client.call<{ projectId: string; name: string }>("browser.importProject", {
      file: new File([new Uint8Array(flatNfdZip)], "caf\u00e9.zip", { type: "application/zip" }),
    });
    expect(secondNfd.name).toBe("café-2");
  });

  it("retries transient NoModificationAllowedError during OPFS export and propagates non-lock errors immediately", async () => {
    const created = await client.call<{ projectId: string }>("browser.createProject", { name: "lock-retry-export" });
    await client.call("content.save", { projectId: created.projectId, path: "note.md", content: "hello-retry" });
    const info = await client.call<{ name: string; rootPath: string }>("connection.projectInfo", {
      projectId: created.projectId,
    });

    const proto = FileSystemFileHandle.prototype;
    const origGetFile = proto.getFile;
    let transientFailures = 2;
    proto.getFile = async function () {
      if (this.name === "note.md" && transientFailures > 0) {
        transientFailures -= 1;
        throw new DOMException("transient lock", "NoModificationAllowedError");
      }
      return origGetFile.call(this);
    };
    try {
      const exported = await exportBrowserProjectZip(created.projectId, async () => info);
      expect(transientFailures).toBe(0);
      const unzipped = unzipSync(new Uint8Array(await exported.blob.arrayBuffer()));
      const noteKey = Object.keys(unzipped).find((key) => key.endsWith("/note.md"));
      expect(noteKey).toBeDefined();
      expect(strFromU8(unzipped[noteKey!])).toBe("hello-retry");
    } finally {
      proto.getFile = origGetFile;
    }

    let nonLockAttempts = 0;
    proto.getFile = async function () {
      if (this.name === "note.md") {
        nonLockAttempts += 1;
        throw new DOMException("corrupted", "DataError");
      }
      return origGetFile.call(this);
    };
    try {
      await expect(exportBrowserProjectZip(created.projectId, async () => info)).rejects.toMatchObject({
        name: "DataError",
      });
      expect(nonLockAttempts).toBe(1);
    } finally {
      proto.getFile = origGetFile;
    }
  });
});
