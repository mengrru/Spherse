import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { McpConfigStore, normalizeMcpConfig, normalizeMcpServer } from "../../../store/mcp-config.js";
import { NodeFsPort } from "../../../node/node-fs-port.js";
import { cleanupDir, createTempProject, ensureDir, writeFile } from "../../helpers.js";

describe("trusted flag on MCP server config", () => {
  it("defaults to untrusted: the flag is absent unless the raw entry says trusted: true", () => {
    const untrusted = normalizeMcpServer({ id: "a", name: "fs", transport: "stdio", command: "npx" });
    expect(untrusted).not.toBeNull();
    expect("trusted" in untrusted!).toBe(false);

    for (const raw of [false, "true", 1, null]) {
      expect(
        normalizeMcpServer({ id: "a", name: "fs", transport: "stdio", command: "npx", trusted: raw }),
      ).not.toHaveProperty("trusted");
    }
  });

  it("keeps trusted: true on stdio and http servers", () => {
    const stdio = normalizeMcpServer({ id: "a", name: "fs", transport: "stdio", command: "npx", trusted: true });
    expect(stdio).toMatchObject({ trusted: true, transport: "stdio" });
    const http = normalizeMcpServer({
      id: "b",
      name: "web",
      transport: "http",
      url: "https://example.test/mcp",
      trusted: true,
    });
    expect(http).toMatchObject({ trusted: true, transport: "http" });
  });

  it("round-trips trusted through normalizeMcpConfig", () => {
    const normalized = normalizeMcpConfig({
      servers: [
        { id: "a", name: "fs", transport: "stdio", command: "npx", trusted: true },
        { id: "b", name: "web", transport: "http", url: "https://example.test/mcp" },
      ],
    });
    expect(normalized.servers.map((server) => server.trusted === true)).toEqual([true, false]);
  });
});

describe("McpConfigStore with trusted servers", () => {
  let agentDir: string;
  let store: McpConfigStore;
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await createTempProject();
    agentDir = ".spherse/agents/test-agent-a1b2c3";
    await ensureDir(tmpRoot, agentDir);
    store = new McpConfigStore(new NodeFsPort(tmpRoot), `${agentDir}/mcp.json`);
  });

  afterEach(async () => {
    await cleanupDir(tmpRoot);
  });

  it("persists trusted and drops it again when a later save omits it", async () => {
    await store.saveConfig({
      servers: [{ id: "a", name: "fs", transport: "http", url: "https://example.test/mcp", trusted: true }],
    });
    expect(await store.getConfig()).toMatchObject({ servers: [{ id: "a", trusted: true }] });

    await store.saveConfig({ servers: [{ id: "a", name: "fs", transport: "http", url: "https://example.test/mcp" }] });
    const read = await store.getConfig();
    expect(read.servers[0]).not.toHaveProperty("trusted");
  });

  it("treats a config that fails to parse as a load failure, not as an empty config", async () => {
    await writeFile(tmpRoot, `${agentDir}/mcp.json`, "{broken json");
    await expect(store.getConfig()).rejects.toThrow();
  });
});
