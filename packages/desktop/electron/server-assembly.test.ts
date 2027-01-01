import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let userDataDir = "";
const updateOpenProjectNameMock = vi.fn();

vi.mock("electron", () => ({
  app: { getVersion: () => "0.0.0-test", isPackaged: false },
}));

vi.mock("./settings.js", () => ({
  getServerToken: () => "assembly-test-token",
  getMobileAccess: () => ({ enabled: false, mode: "quick" }),
  getModelSettingsPath: () => path.join(userDataDir, "model-settings.json"),
  getLocale: () => "zh-CN",
  updateOpenProjectName: (...args: unknown[]) => updateOpenProjectNameMock(...args),
}));

vi.mock("./tunnel/manager.js", () => ({
  getTunnelManager: () => ({ getState: () => ({ status: "stopped", publicUrl: null, startedAt: null, error: null }) }),
}));

import {
  ensureServer,
  stopServer,
  getServerPort,
  registerProject,
  unregisterProject,
} from "./server.js";

const CONTRACT_AGENT = `---
name: Contract Agent
---

Contract agent.`;

interface RpcResponse {
  status: number;
  body: unknown;
}

describe("desktop server assembly with real @spherse/server", () => {
  beforeAll(async () => {
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-server-assembly-"));
    fs.writeFileSync(
      path.join(userDataDir, "model-settings.json"),
      JSON.stringify({
        text: {
          defaultModel: "custom-assembly/m1",
          providers: { "custom-assembly": { apiKey: "sk-assembly" } },
          sampling: { temperature: 0.3 },
        },
        image: { defaultModel: "", providers: {} },
        customProviders: [
          {
            id: "custom-assembly",
            name: "Assembly",
            baseUrl: "https://assembly.example/v1",
            models: ["m1"],
            keyless: false,
          },
        ],
      }),
    );
    await ensureServer();
  }, 30_000);

  afterAll(async () => {
    await stopServer();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }, 30_000);

  async function rpcRaw(method: string, params: Record<string, unknown> = {}): Promise<RpcResponse> {
    const port = getServerPort();
    const res = await fetch(`http://localhost:${port}/api/rpc-debug`, {
      method: "POST",
      headers: {
        Authorization: "Bearer assembly-test-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ method, params }),
    });
    return { status: res.status, body: await res.json() };
  }

  async function rpc(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const { status, body } = await rpcRaw(method, params);
    expect(status, `${method} should succeed`).toBe(200);
    return body;
  }

  it("server startup loads model settings from the seeded file", async () => {
    const settings = (await rpc("settings.getModels")) as {
      models: { text: { defaultModel: string; providers: Record<string, { configured: boolean }> } };
    };
    expect(settings.models.text.defaultModel).toBe("custom-assembly/m1");
    expect(settings.models.text.providers["custom-assembly"]).toEqual({ configured: true });
  });

  it("custom providers are registered on the agent host models service", async () => {
    const providers = (await rpc("settings.supportedProviders")) as Record<
      string,
      { name: string; custom?: boolean }
    >;
    expect(providers["custom-assembly"]).toMatchObject({ name: "Assembly", custom: true });
  });

  it("project write facade contract: content.* over RPC reaches disk through the real project service", async () => {
    const projectRoot = fs.mkdtempSync(path.join(userDataDir, "write-contract-"));
    const { projectId } = await registerProject(projectRoot);
    try {
      await expect(
        rpc("content.save", { projectId, path: "notes/hello.md", content: "written over rpc" }),
      ).resolves.toEqual({ ok: true });
      expect(fs.readFileSync(path.join(projectRoot, "notes", "hello.md"), "utf8")).toBe("written over rpc");

      await rpc("content.mkdir", { projectId, path: "notes/sub" });
      await rpc("content.touch", { projectId, path: "notes/sub/empty.md" });
      expect(fs.statSync(path.join(projectRoot, "notes", "sub")).isDirectory()).toBe(true);
      expect(fs.readFileSync(path.join(projectRoot, "notes", "sub", "empty.md"), "utf8")).toBe("");

      await rpc("content.rename", { projectId, path: "notes/hello.md", to: "notes/renamed.md" });
      expect(fs.existsSync(path.join(projectRoot, "notes", "hello.md"))).toBe(false);
      expect(fs.readFileSync(path.join(projectRoot, "notes", "renamed.md"), "utf8")).toBe("written over rpc");

      const denied = await rpcRaw("content.save", {
        projectId,
        path: ".spherse/agents/contract-agent/profile.md",
        content: "must not land",
      });
      expect(denied.status).toBe(400);
      expect(denied.body).toMatchObject({ code: 101 });
      expect(fs.existsSync(path.join(projectRoot, ".spherse", "agents", "contract-agent", "profile.md"))).toBe(
        false,
      );

      await rpc("content.delete", { projectId, path: "notes" });
      expect(fs.existsSync(path.join(projectRoot, "notes"))).toBe(false);
    } finally {
      await unregisterProject(projectId);
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  }, 60_000);

  it("sessions service contract: create → rename → status over RPC persists through the real sessions service", async () => {
    const projectRoot = fs.mkdtempSync(path.join(userDataDir, "sessions-contract-"));
    const { projectId } = await registerProject(projectRoot);
    try {
      const agent = (await rpc("agents.create", {
        projectId,
        slugBase: "contract-agent",
        content: CONTRACT_AGENT,
      })) as { id: string };
      const created = (await rpc("sessions.create", {
        projectId,
        agentId: agent.id,
        title: "Contract session",
      })) as { sessionId: string };
      const sessionRef = { projectId, agentId: agent.id, sessionId: created.sessionId };

      const renamed = await rpc("sessions.rename", { ...sessionRef, title: "Renamed over RPC" });
      expect(renamed).toMatchObject({
        id: created.sessionId,
        agentId: agent.id,
        title: "Renamed over RPC",
        status: "active",
      });

      const status = await rpc("sessions.status", sessionRef);
      expect(status).toMatchObject({ currentTokens: expect.any(Number) });

      await unregisterProject(projectId);
      const reopened = await registerProject(projectRoot);
      expect(reopened.projectId).toBe(projectId);

      expect(await rpc("sessions.listByAgent", { projectId, agentId: agent.id })).toMatchObject([
        { id: created.sessionId, agentId: agent.id, title: "Renamed over RPC" },
      ]);
      expect(await rpc("sessions.get", sessionRef)).toMatchObject({
        id: created.sessionId,
        title: "Renamed over RPC",
      });
    } finally {
      await unregisterProject(projectId);
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  }, 60_000);

  it("project basic info contract: settings.updateBasicInfo persists project.yaml, syncs connection.projects, and triggers updateOpenProjectName", async () => {
    updateOpenProjectNameMock.mockClear();
    const projectRoot = fs.mkdtempSync(path.join(userDataDir, "basic-info-contract-"));
    const registered = await registerProject(projectRoot);
    try {
      expect(registered.name).toBe(path.basename(projectRoot));
      expect(await rpc("settings.getBasicInfo", { projectId: registered.projectId })).toEqual({
        ok: true,
        name: path.basename(projectRoot),
      });

      const updated = await rpc("settings.updateBasicInfo", {
        projectId: registered.projectId,
        name: "  桌面空间新名称  ",
      });
      expect(updated).toEqual({ ok: true, name: "桌面空间新名称" });
      expect(
        fs.readFileSync(path.join(projectRoot, ".spherse", "project.yaml"), "utf8"),
      ).toContain("name: 桌面空间新名称");
      expect(updateOpenProjectNameMock).toHaveBeenCalledWith(
        registered.projectId,
        "桌面空间新名称",
        path.resolve(projectRoot),
      );

      const projects = (await rpc("connection.projects")) as Array<{ id: string; name: string }>;
      expect(projects.find((entry) => entry.id === registered.projectId)?.name).toBe("桌面空间新名称");

      await unregisterProject(registered.projectId);
      const reopened = await registerProject(projectRoot);
      expect(reopened.projectId).toBe(registered.projectId);
      expect(reopened.name).toBe("桌面空间新名称");
    } finally {
      await unregisterProject(registered.projectId);
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  }, 60_000);
});
