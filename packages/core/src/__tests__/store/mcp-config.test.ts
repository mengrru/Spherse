import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import path from "node:path";
import { McpConfigStore } from "../../store/mcp-config.js";
import { createSilentLogger } from "../../logger.js";
import { NodeFsPort } from "../../node/node-fs-port.js";
import { cleanupDir, createTempProject, ensureDir, pathExists, writeFile } from "../helpers.js";

describe("McpConfigStore", () => {
  let agentDir: string;
  let store: McpConfigStore;
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await createTempProject();
    agentDir = path.join(tmpRoot, "agents", "test-agent-a1b2c3");
    await ensureDir(tmpRoot, "agents/test-agent-a1b2c3");
    store = new McpConfigStore(new NodeFsPort(tmpRoot), "agents/test-agent-a1b2c3/mcp.json");
  });

  afterEach(async () => {
    await cleanupDir(tmpRoot);
  });

  it("getConfig returns empty config when mcp.json missing", async () => {
    const config = await store.getConfig();
    expect(config.servers).toEqual([]);
  });

  it("saveConfig writes normalized config and getConfig reads it back", async () => {
    const saved = await store.saveConfig({
      servers: [
        {
          id: "a",
          name: "fs",
          enabled: true,
          transport: "stdio",
          command: "npx",
          args: ["-y", "srv"],
        },
      ],
    });
    expect(saved.servers).toHaveLength(1);

    const read = await store.getConfig();
    expect(read.servers).toHaveLength(1);
    expect(read.servers[0]).toEqual({
      id: "a",
      name: "fs",
      enabled: true,
      transport: "stdio",
      command: "npx",
      args: ["-y", "srv"],
    });
    expect(pathExists(agentDir, "mcp.json")).toBe(true);
  });

  it("saveConfig drops invalid servers on write", async () => {
    const saved = await store.saveConfig({
      servers: [
        { id: "ok", name: "ok", enabled: true, transport: "stdio", command: "c" },
        { id: "bad", name: "bad", enabled: true, transport: "ws" },
      ],
    });
    expect(saved.servers).toHaveLength(1);
    expect(saved.servers[0].id).toBe("ok");
  });

  it("getConfig dedupes servers by id on read", async () => {
    await store.saveConfig({
      servers: [
        { id: "dup", name: "first", enabled: true, transport: "stdio", command: "a" },
        { id: "dup", name: "second", enabled: true, transport: "stdio", command: "b" },
      ],
    });
    const read = await store.getConfig();
    expect(read.servers).toHaveLength(1);
    expect(read.servers[0].name).toBe("first");
  });

  it("reports a dropped entry by server name and reason only, never by its url, headers or env", async () => {
    const warn = vi.fn();
    const observed = new McpConfigStore(
      new NodeFsPort(tmpRoot),
      "agents/test-agent-a1b2c3/mcp.json",
      Object.assign(createSilentLogger(), { warn }),
    );
    const secrets = ["sk-secret-token-value", "Bearer secret-header-value", "https://user:secret-password@legacy.example.test/sse"];
    const legacy = {
      id: "legacy",
      name: "legacy sse",
      transport: "sse",
      url: secrets[2],
      headers: { Authorization: secrets[1] },
      env: { API_TOKEN: secrets[0] },
    };
    const kept = { id: "ok", name: "ok", enabled: true, transport: "http", url: "https://example.test/mcp" };
    await writeFile(tmpRoot, "agents/test-agent-a1b2c3/mcp.json", JSON.stringify({ servers: [legacy, kept] }));

    const read = await observed.getConfig();
    const saved = await observed.saveConfig({ servers: [legacy] });

    expect(read.servers).toEqual([kept]);
    expect(saved.servers).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(2);
    for (const secret of secrets) {
      expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
    }
    expect(warn.mock.calls[0]).toEqual([
      { server: "legacy sse", reason: "sse transport was removed; dropping server (migrate the server to streamable http)" },
      "mcp config entry dropped",
    ]);
  });
});
