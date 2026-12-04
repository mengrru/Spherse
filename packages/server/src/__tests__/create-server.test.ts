import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import net, { type AddressInfo, type Server } from "node:net";
import os from "node:os";
import path from "node:path";
import { createMultiProjectServer, DEFAULT_SERVER_PORT, type MultiProjectServer } from "../index.js";

function occupyPort(port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function closeNet(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe("createMultiProjectServer port binding", () => {
  const servers: MultiProjectServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop()!;
      await s.close();
    }
  });

  it("exports DEFAULT_SERVER_PORT constant", () => {
    expect(DEFAULT_SERVER_PORT).toBe(53972);
  });

  it("binds to the configured port when free", async () => {
    const port = await getFreePort();
    const server = await createMultiProjectServer({ port });
    servers.push(server);
    const address = server.fastify.server.address() as AddressInfo;
    expect(address.port).toBe(port);
  });

  it("enables forceCloseConnections so close cannot hang on leftover sockets", async () => {
    const port = await getFreePort();
    const server = await createMultiProjectServer({ port });
    servers.push(server);
    expect(server.fastify.initialConfig.forceCloseConnections).toBe(true);
  });

  it("falls back to an OS-assigned port when the preferred port is in use", async () => {
    const port = await getFreePort();
    const blocker = await occupyPort(port);
    try {
      const server = await createMultiProjectServer({ port });
      servers.push(server);
      const address = server.fastify.server.address() as AddressInfo;
      expect(address.port).not.toBe(port);
      expect(address.port).toBeGreaterThan(0);
    } finally {
      await closeNet(blocker);
    }
  });

  it("close is idempotent and concurrent calls share one teardown", async () => {
    const port = await getFreePort();
    const server = await createMultiProjectServer({ port });
    servers.push(server);
    const closeSpy = vi.spyOn(server.fastify, "close");

    await Promise.all([server.close(), server.close()]);

    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(server.fastify.server.listening).toBe(false);
  });
});

describe("createMultiProjectServer model settings", () => {
  const servers: MultiProjectServer[] = [];
  const dirs: string[] = [];

  const createDir = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-create-server-"));
    dirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    while (servers.length > 0) {
      const server = servers.pop()!;
      await server.close();
    }
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("seeds the run config of projects registered after startup from the persisted model settings", async () => {
    const modelSettingsPath = path.join(createDir(), "nested", "model-settings.json");
    fs.mkdirSync(path.dirname(modelSettingsPath), { recursive: true });
    fs.writeFileSync(
      modelSettingsPath,
      JSON.stringify({
        text: {
          defaultModel: "openai/gpt-4o",
          providers: {},
          sampling: { temperature: 0.3, topP: 0.9 },
          thinkingLevel: "low",
        },
        image: { defaultModel: "", providers: {} },
        customProviders: [],
      }),
    );
    const server = await createMultiProjectServer({ port: 0, modelSettingsPath });
    servers.push(server);

    const record = await server.registry.register(createDir());

    expect(record.handle.sessions.runConfig.current()).toEqual({
      defaultModel: "openai/gpt-4o",
      sampling: { temperature: 0.3, topP: 0.9 },
      thinkingLevel: "low",
    });
  });
});
