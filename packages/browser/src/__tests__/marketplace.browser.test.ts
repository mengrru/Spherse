import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "../worker/polyfills.js";
import { strToU8, zipSync } from "fflate";
import {
  RpcErrorCode,
  type MarketplaceManifestResponse,
  type MarketplaceProjectManifestResponse,
  type MarketplacePromptManifestResponse,
  type RpcClientFrame,
  type RpcServerFrame,
} from "@spherse/contracts";
import { OpfsFsPort } from "@spherse/storage/opfs";
import { RpcClient, type RpcTransport } from "@spherse/rpc";
import type { RpcLogger } from "@spherse/rpc/host";
import type { MarketplaceFetch } from "@spherse/rpc/marketplace";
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

const SKILL_MANIFEST_URL = "https://market.test/spherse/skills/manifest.json";
const PROJECT_MANIFEST_URL = "https://market.test/spherse/projects/manifest.json";
const PROMPTS_BASE_URL = "https://market.test/spherse/prompts";

async function clearOpfs(): Promise<void> {
  const root = await navigator.storage.getDirectory();
  for await (const [name] of (root as unknown as AsyncIterable<[string, FileSystemHandle]>)) {
    await root.removeEntry(name, { recursive: true }).catch(() => {});
  }
}

async function listOpfsProjectDirs(): Promise<string[]> {
  try {
    const root = await navigator.storage.getDirectory();
    const projects = await root.getDirectoryHandle("projects", { create: false });
    const dirs: string[] = [];
    for await (const [name, handle] of (projects as unknown as AsyncIterable<[string, FileSystemHandle]>)) {
      if (handle.kind === "directory") dirs.push(name);
    }
    return dirs.sort();
  } catch {
    return [];
  }
}

function buildSkillZip(name: string, version: string, body: string): Uint8Array {
  return zipSync({
    [`${name}/`]: new Uint8Array(0),
    [`${name}/SKILL.md`]: strToU8(
      `---\nname: ${name}\ndescription: Skill ${name}\nversion: ${version}\n---\n\n${body}\n`,
    ),
    [`${name}/references/手册.md`]: strToU8(`guide ${version}`),
  });
}

function buildProjectZip(folder: string, options?: { brokenYaml?: boolean }): Uint8Array {
  return zipSync({
    [`${folder}/`]: new Uint8Array(0),
    [`${folder}/.spherse/project.yaml`]: strToU8(
      options?.brokenYaml
        ? "id: [broken"
        : `id: FIXED123\nname: 未命名文件夹\ncreated: 1700000000000\nwelcomePage:\n  path: 仪表盘.html\n`,
    ),
    [`${folder}/.spherse/agents/wizard-123456/profile.md`]: strToU8(
      "---\nname: Wizard\ntools:\n  - read_file\n---\n\nHello wizard.\n",
    ),
    [`${folder}/.spherse/agents/wizard-123456/memory/core.md`]: strToU8("# Core Memory"),
    [`${folder}/.spherse/agents/wizard-123456/memory/memory.db`]: strToU8("sqlite-bytes"),
    [`${folder}/.spherse/agents/wizard-123456/memory/memory.db-wal`]: strToU8("wal-bytes"),
    [`${folder}/.spherse/agents/wizard-123456/sessions.db`]: strToU8("sqlite-sessions"),
    [`${folder}/.spherse/agents/wizard-123456/sessions.db-shm`]: strToU8("shm-bytes"),
    [`${folder}/仪表盘.html`]: strToU8("<h1>Dashboard</h1>"),
    [`${folder}/🪄 魔法手机.html`]: strToU8("<h1>Magic</h1>"),
  });
}

describe("BrowserRpcApp marketplaces (OPFS + real runtime)", () => {
  let app: BrowserRpcApp;
  let client: RpcClient;
  let transport: MessagePortTransport;
  let routes: Record<string, () => Response>;

  beforeEach(async () => {
    await clearOpfs();
    routes = {};
    const fetchFn: MarketplaceFetch = async (url, init) => {
      if (init && "headers" in init) {
        throw new Error("browser marketplace fetch must stay a CORS simple request without custom headers");
      }
      const handler = routes[url];
      return handler ? handler() : new Response("not found", { status: 404 });
    };

    app = await BrowserRpcApp.create({
      logger: silentLogger,
      marketplace: {
        fetchFn,
        skillManifestUrl: SKILL_MANIFEST_URL,
        projectManifestUrl: PROJECT_MANIFEST_URL,
        promptBaseUrl: PROMPTS_BASE_URL,
      },
    });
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

  it("fetches prompts with zh-tw -> zh-cn fallback and maps total 404 to AppNotFound (100)", async () => {
    const zhCn: MarketplacePromptManifestResponse = {
      schemaVersion: 1,
      generatedAt: "2026-12-06T00:00:00Z",
      language: "zh-cn",
      prompts: [{ id: "rp", title: "角色扮演", description: "desc", category: "娱乐", content: "body" }],
    };
    routes[`${PROMPTS_BASE_URL}/zh-cn.json`] = () =>
      new Response(JSON.stringify(zhCn), { status: 200, headers: { "content-type": "application/json" } });

    const res = await client.call<MarketplacePromptManifestResponse>("marketplace.prompts", { language: "zh-tw" });
    expect(res).toEqual(zhCn);

    routes = {};
    await expect(client.call("marketplace.prompts", { language: "fr-fr" })).rejects.toMatchObject({
      code: RpcErrorCode.AppNotFound,
    });
  });

  it("lists, installs, and overwrites a marketplace skill in OPFS", async () => {
    const { projectId } = await client.call<{ projectId: string }>("browser.createProject", { name: "SkillProj" });

    let version = "1.0.0";
    let body = "Version one";
    const skillZipUrl = "https://market.test/spherse/skills/cottage-1.0.0.zip";
    const skillManifest = (): MarketplaceManifestResponse => ({
      schemaVersion: 1,
      generatedAt: "2026-12-06T00:00:00Z",
      skills: [
        {
          name: "cottage",
          description: "Cottage skill",
          version,
          zipUrl: skillZipUrl,
          size: 512,
          updatedAt: "2026-12-06T00:00:00Z",
        },
      ],
    });
    routes[SKILL_MANIFEST_URL] = () => new Response(JSON.stringify(skillManifest()), { status: 200 });
    routes[skillZipUrl] = () => new Response(new Uint8Array(buildSkillZip("cottage", version, body)), { status: 200 });

    const listed = await client.call<MarketplaceManifestResponse>("skills.listMarketplace", { projectId });
    expect(listed.skills).toHaveLength(1);

    const installed = await client.call<{ name: string; version?: string; files: string[]; instructions: string }>(
      "skills.installMarketplace",
      { projectId, name: "cottage", version: "1.0.0" },
    );
    expect(installed).toMatchObject({
      name: "cottage",
      version: "1.0.0",
      instructions: "Version one",
      files: ["references/手册.md"],
    });

    const projectSkills = await client.call<Array<{ name: string; source: string }>>("skills.list", { projectId });
    expect(projectSkills.some((s) => s.name === "cottage" && s.source === "project")).toBe(true);

    body = "Version updated";
    const overwritten = await client.call<{ instructions: string }>("skills.installMarketplace", {
      projectId,
      name: "cottage",
      version: "1.0.0",
    });
    expect(overwritten.instructions).toBe("Version updated");
  });

  it("installs marketplace projects into OPFS, skips SQLite dbs, preserves core.md, handles duplicates/concurrency/orphans, and rolls back failures", async () => {
    const projectZipUrl = "https://market.test/spherse/projects/demo-world-1.0.0.zip";
    const brokenZipUrl = "https://market.test/spherse/projects/broken-world-1.0.0.zip";
    const projectManifest: MarketplaceProjectManifestResponse = {
      schemaVersion: 1,
      generatedAt: "2026-12-06T00:00:00Z",
      projects: [
        {
          name: "demo-world",
          description: "Demo world",
          version: "1.0.0",
          category: "示例",
          zipUrl: projectZipUrl,
          size: 2048,
          updatedAt: "2026-12-06T00:00:00Z",
        },
        {
          name: "broken-world",
          description: "Broken project",
          version: "1.0.0",
          category: "示例",
          zipUrl: brokenZipUrl,
          size: 512,
          updatedAt: "2026-12-06T00:00:00Z",
        },
      ],
    };
    routes[PROJECT_MANIFEST_URL] = () => new Response(JSON.stringify(projectManifest), { status: 200 });
    routes[projectZipUrl] = () => new Response(new Uint8Array(buildProjectZip("demo-world")), { status: 200 });
    routes[brokenZipUrl] = () =>
      new Response(new Uint8Array(buildProjectZip("broken-world", { brokenYaml: true })), { status: 200 });

    const manifest = await client.call<MarketplaceProjectManifestResponse>("marketplace.projects", {});
    expect(manifest.projects.map((p) => p.name)).toEqual(["demo-world", "broken-world"]);

    const orphan = await OpfsFsPort.open("projects/demo-world");
    await orphan.writeFile("orphan.txt", "do-not-overwrite");

    const [first, second] = await Promise.all([
      client.call<{ projectRoot: string; projectId?: string }>("marketplace.installProject", {
        name: "demo-world",
        version: "1.0.0",
      }),
      client.call<{ projectRoot: string; projectId?: string }>("marketplace.installProject", {
        name: "demo-world",
        version: "1.0.0",
      }),
    ]);

    expect(first.projectId).toBeTruthy();
    expect(second.projectId).toBeTruthy();
    expect(first.projectId).not.toBe(second.projectId);
    expect(first.projectRoot).not.toBe(second.projectRoot);
    expect(await orphan.readFile("orphan.txt")).toBe("do-not-overwrite");

    const firstRecord = app.registry.get(first.projectId!)!;
    const secondRecord = app.registry.get(second.projectId!)!;
    expect([firstRecord.entry.name, secondRecord.entry.name].sort()).toEqual(["demo-world", "demo-world-2"]);
    expect([firstRecord.entry.dirName, secondRecord.entry.dirName].sort()).toEqual(["demo-world-2", "demo-world-3"]);
    expect(await firstRecord.handle.project.fsPort.stat(".spherse/agents/wizard-123456/sessions.db")).toBeNull();
    expect(await firstRecord.handle.project.fsPort.stat(".spherse/agents/wizard-123456/sessions.db-shm")).toBeNull();
    expect(await firstRecord.handle.project.fsPort.stat(".spherse/agents/wizard-123456/memory/memory.db")).toBeNull();
    expect(await firstRecord.handle.project.fsPort.stat(".spherse/agents/wizard-123456/memory/memory.db-wal")).toBeNull();
    expect(await firstRecord.handle.project.fsPort.readFile(".spherse/agents/wizard-123456/memory/core.md")).toBe(
      "# Core Memory",
    );
    expect(await firstRecord.handle.project.fsPort.readFile("🪄 魔法手机.html")).toBe("<h1>Magic</h1>");

    const welcome = await client.call<{ path: string | null }>("settings.getWelcomePage", {
      projectId: first.projectId!,
    });
    expect(welcome.path).toBe("仪表盘.html");

    const dirsBeforeFail = await listOpfsProjectDirs();
    await expect(
      client.call("marketplace.installProject", { name: "broken-world", version: "1.0.0" }),
    ).rejects.toThrow();
    expect(await listOpfsProjectDirs()).toEqual(dirsBeforeFail);
  });

  it("regenerates projectId when a warmup-failed registry entry already claims that id", async () => {
    client.dispose();
    transport.close();
    await app.registry.removeAll();
    await clearOpfs();

    const brokenPort = await OpfsFsPort.open("projects/failed-world");
    await brokenPort.writeFile(".spherse/project.yaml", "id: [broken");
    const root = await navigator.storage.getDirectory();
    const regHandle = await root.getFileHandle("spherse-registry.json", { create: true });
    const writable = await regHandle.createWritable();
    await writable.write(
      JSON.stringify({
        projects: [
          {
            id: "FIXED123",
            name: "failed-world",
            dirName: "failed-world",
            createdAt: 1,
            lastOpened: "2026-12-06T00:00:00Z",
          },
        ],
      }),
    );
    await writable.close();

    const zipUrl = "https://market.test/spherse/projects/demo-world-1.0.0.zip";
    routes = {
      [PROJECT_MANIFEST_URL]: () =>
        new Response(
          JSON.stringify({
            schemaVersion: 1,
            generatedAt: "2026-12-06T00:00:00Z",
            projects: [
              {
                name: "demo-world",
                description: "Demo",
                version: "1.0.0",
                category: "示例",
                zipUrl,
                size: 1024,
                updatedAt: "2026-12-06T00:00:00Z",
              },
            ],
          }),
          { status: 200 },
        ),
      [zipUrl]: () => new Response(new Uint8Array(buildProjectZip("demo-world")), { status: 200 }),
    };

    app = await BrowserRpcApp.create({
      logger: silentLogger,
      marketplace: {
        fetchFn: async (url) => (routes[url] ? routes[url]() : new Response("not found", { status: 404 })),
        skillManifestUrl: SKILL_MANIFEST_URL,
        projectManifestUrl: PROJECT_MANIFEST_URL,
        promptBaseUrl: PROMPTS_BASE_URL,
      },
    });
    const channel = new MessageChannel();
    app.attachPort(channel.port1);
    transport = new MessagePortTransport(channel.port2);
    client = new RpcClient(transport);
    await client.connect();

    const installed = await client.call<{ projectRoot: string; projectId?: string }>(
      "marketplace.installProject",
      { name: "demo-world", version: "1.0.0" },
    );
    expect(installed.projectId).toBeTruthy();
    expect(installed.projectId).not.toBe("FIXED123");
  });
});
