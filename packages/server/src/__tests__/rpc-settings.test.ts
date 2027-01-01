import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelSettingsResponse } from "@spherse/contracts";
import { NodeFsPort } from "@spherse/storage/node";
import { createAgentHost, type AgentHost, type ProviderCatalog, type SessionsService } from "@spherse/core";
import { connectionGroup, settingsGlobalGroup, settingsProjectGroup } from "@spherse/rpc/methods";
import {
  createModelSettingsPort,
  createRunConfigFanout,
  type ModelSettingsStore,
  type RunConfigChange,
} from "@spherse/rpc/model-settings";
import { attachAppRpc, type RpcHandlerEntry } from "@spherse/rpc/registry";
import { mountGroup, type MountedGroup } from "@spherse/rpc/testing";
import { createNodeModelSettingsStore } from "../model-settings.js";
import {
  callMethod,
  createDispatcher,
  methodIndex,
  mountAppGroup,
  tableResolver,
  type DispatcherHarness,
  type ResultFrame,
} from "./rpc-test-support.js";

const alphaRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rpc-settings-alpha-"));

afterAll(() => {
  fs.rmSync(alphaRoot, { recursive: true, force: true });
});

const providerCatalog = {
  demo: {
    id: "demo",
    name: "Demo",
    auth: { type: "apiKey" as const, envKeys: ["DEMO_KEY"] },
    models: [
      {
        id: "demo/m1",
        name: "M1",
        provider: "demo",
        api: "demo",
        reasoning: false,
        input: ["text"],
      },
    ],
  },
};

const imageProviderCatalog = {
  demo: {
    id: "demo",
    name: "Demo",
    auth: { type: "apiKey" as const, envKeys: ["DEMO_KEY"] },
    models: [
      {
        id: "demo/img-1",
        name: "Img 1",
        provider: "demo",
        api: "demo",
        reasoning: false,
        input: ["text", "image"],
      },
    ],
  },
};

const sanitizedSettings = {
  models: {
    text: {
      defaultModel: "demo/m1",
      providers: { demo: { configured: true } },
      sampling: { temperature: 0.5 },
      thinkingLevel: "low" as const,
    },
    image: { defaultModel: "", providers: {} },
  },
  customProviders: [],
};

const projectInfos = [
  { id: "p1", name: "alpha", rootPath: alphaRoot, lastOpened: "2026-01-02T00:00:00.000Z" },
  { id: "p2", name: "beta", rootPath: "/tmp/beta" },
];

const listProjects = vi.fn(() => projectInfos);

const modelSettings = {
  sanitize: vi.fn(() => sanitizedSettings),
  apply: vi.fn(() => sanitizedSettings),
};

const projectService = {
  getBasicInfo: vi.fn(() => ({ name: "Alpha Space" })),
  updateName: vi.fn(async (name: string) => ({ name })),
  getAiAccessSettings: vi.fn(() => ({ deniedPaths: ["/secret"] })),
  updateAiAccessSettings: vi.fn(async () => ({ deniedPaths: ["/next"] })),
  getWelcomePageSettings: vi.fn(() => ({ path: "welcome.md" })),
  updateWelcomePageSettings: vi.fn(async () => ({ path: "next.md" })),
  getSidePanelSettings: vi.fn(() => ({ path: null })),
  updateSidePanelSettings: vi.fn(async () => ({ path: "panel.md" })),
  getFloatingPanelSettings: vi.fn(() => ({ panels: [] })),
  addFloatingPanel: vi.fn(async () => ({
    panel: { id: "fp1", path: "widget.html" },
    panels: [{ id: "fp1", path: "widget.html" }],
  })),
  updateFloatingPanel: vi.fn(async () => ({
    panel: { id: "fp1", path: "widget.html", hidden: true },
    panels: [{ id: "fp1", path: "widget.html", hidden: true }],
  })),
  removeFloatingPanel: vi.fn(async () => ({
    removed: { id: "fp1", path: "widget.html" },
    panels: [],
  })),
  fsPort: new NodeFsPort(alphaRoot),
  writeFile: vi.fn(async () => {}),
};

let host: AgentHost;
let settingsProject: MountedGroup;
let appMethods: Map<string, RpcHandlerEntry>;
let settingsProjectMethods: Map<string, RpcHandlerEntry>;
let getSupportedProviders: MockInstance<() => ProviderCatalog>;
let getImageSupportedProviders: MockInstance<() => ProviderCatalog>;

beforeAll(async () => {
  host = await createAgentHost();
  getSupportedProviders = vi.spyOn(host.models, "getSupportedProviders").mockReturnValue(providerCatalog);
  getImageSupportedProviders = vi.spyOn(host.models, "getImageSupportedProviders").mockReturnValue(
    imageProviderCatalog,
  );
  const appRpc = await attachAppRpc(host.ctx, {
    groups: [connectionGroup, settingsGlobalGroup],
    config: { authRequired: false, appVersion: "test", listProjects, listProjectMethods: () => [], modelSettings },
  });
  appMethods = appRpc.methods;
  settingsProject = await mountGroup(settingsProjectGroup, { services: { project: projectService } });
  settingsProjectMethods = settingsProject.methods;
});

afterAll(async () => {
  vi.restoreAllMocks();
  await settingsProject.dispose();
  await host.dispose();
});

async function call(method: string, params?: unknown): Promise<ResultFrame> {
  return createDispatcher({
    appMethods,
    projectMethods: methodIndex(settingsProjectMethods),
    resolveProject: tableResolver({ p1: settingsProjectMethods }),
  }).dispatch(method, params as Record<string, unknown> | undefined);
}

describe("rpc connection methods", () => {
  it("connection.info returns authRequired and appVersion", async () => {
    const frame = await call("connection.info");
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(frame.data).toEqual({
      serverVersion: "0.1.0",
      authRequired: false,
      apiVersion: "1",
      appVersion: "test",
    });
  });

  it("connection.projects maps listInfo entries", async () => {
    const frame = await call("connection.projects");
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(frame.data).toEqual([
      { id: "p1", name: "alpha", lastOpened: "2026-01-02T00:00:00.000Z" },
      { id: "p2", name: "beta" },
    ]);
    expect(listProjects).toHaveBeenCalled();
  });

  it("connection.projectInfo returns project details", async () => {
    const frame = await call("connection.projectInfo", { projectId: "p1" });
    expect(frame.data).toEqual({
      id: "p1",
      name: "alpha",
      rootPath: alphaRoot,
      lastOpened: "2026-01-02T00:00:00.000Z",
    });
  });

  it("connection.projectInfo maps unknown project to app error 100", async () => {
    const frame = await call("connection.projectInfo", { projectId: "nope" });
    expect(frame).toMatchObject({
      type: "result",
      ok: false,
      error: { code: 100, message: "Unknown project" },
    });
  });
});

describe("rpc settings methods (global)", () => {
  it("settings.supportedProviders returns the models provider catalog", async () => {
    const frame = await call("settings.supportedProviders");
    expect(getSupportedProviders).toHaveBeenCalled();
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(frame.data).toEqual(providerCatalog);
  });

  it("settings.imageProviders returns the models image provider catalog", async () => {
    const frame = await call("settings.imageProviders");
    expect(getImageSupportedProviders).toHaveBeenCalled();
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(frame.data).toEqual(imageProviderCatalog);
  });

  it("settings.getModels returns sanitized settings", async () => {
    const frame = await call("settings.getModels");
    expect(modelSettings.sanitize).toHaveBeenCalled();
    expect(frame.data).toEqual(sanitizedSettings);
  });

  it("settings.updateModels delegates to the model settings port", async () => {
    const request = {
      models: {
        text: {
          defaultModel: "demo/m1",
          sampling: { temperature: 0.5 },
          thinkingLevel: "low" as const,
        },
        image: { defaultModel: "" },
      },
    };
    const frame = await call("settings.updateModels", request);
    expect(modelSettings.apply).toHaveBeenCalledWith(request);
    expect(frame.data).toEqual(sanitizedSettings);
  });
});

describe("rpc settings methods (project)", () => {
  it("settings.getBasicInfo returns project name", async () => {
    const frame = await call("settings.getBasicInfo", { projectId: "p1" });
    expect(projectService.getBasicInfo).toHaveBeenCalled();
    expect(frame.data).toEqual({ ok: true, name: "Alpha Space" });
  });

  it("settings.updateBasicInfo forwards project name", async () => {
    const frame = await call("settings.updateBasicInfo", { projectId: "p1", name: "New Alpha" });
    expect(projectService.updateName).toHaveBeenCalledWith("New Alpha");
    expect(frame.data).toEqual({ ok: true, name: "New Alpha" });
  });

  it("settings.getAiAccess returns denied paths", async () => {
    const frame = await call("settings.getAiAccess", { projectId: "p1" });
    expect(projectService.getAiAccessSettings).toHaveBeenCalled();
    expect(frame.data).toEqual({ ok: true, deniedPaths: ["/secret"] });
  });

  it("settings.updateAiAccess forwards denied paths", async () => {
    const frame = await call("settings.updateAiAccess", {
      projectId: "p1",
      deniedPaths: ["/next"],
    });
    expect(projectService.updateAiAccessSettings).toHaveBeenCalledWith(["/next"]);
    expect(frame.data).toEqual({ ok: true, deniedPaths: ["/next"] });
  });

  it("settings.getWelcomePage returns path", async () => {
    const frame = await call("settings.getWelcomePage", { projectId: "p1" });
    expect(frame.data).toEqual({ ok: true, path: "welcome.md" });
  });

  it("settings.updateWelcomePage forwards path", async () => {
    const frame = await call("settings.updateWelcomePage", { projectId: "p1", path: "next.md" });
    expect(projectService.updateWelcomePageSettings).toHaveBeenCalledWith("next.md");
    expect(frame.data).toEqual({ ok: true, path: "next.md" });
  });

  it("settings.getSidePanel returns null path", async () => {
    const frame = await call("settings.getSidePanel", { projectId: "p1" });
    expect(frame.data).toEqual({ ok: true, path: null });
  });

  it("settings.updateSidePanel forwards path", async () => {
    const frame = await call("settings.updateSidePanel", { projectId: "p1", path: "panel.md" });
    expect(projectService.updateSidePanelSettings).toHaveBeenCalledWith("panel.md");
    expect(frame.data).toEqual({ ok: true, path: "panel.md" });
  });

  it("settings.getTheme returns empty content when theme file is missing", async () => {
    const frame = await call("settings.getTheme", { projectId: "p1" });
    expect(frame.data).toEqual({ ok: true, content: "" });
  });

  it("settings.updateTheme writes the theme file", async () => {
    const frame = await call("settings.updateTheme", { projectId: "p1", content: "body{}" });
    expect(projectService.writeFile).toHaveBeenCalledWith(".spherse/theme.css", "body{}");
    expect(frame.data).toEqual({ ok: true });
  });

  it("maps unknown project to app error 100", async () => {
    const frame = await call("settings.getAiAccess", { projectId: "missing" });
    expect(frame).toMatchObject({
      type: "result",
      ok: false,
      error: { code: 100, message: "Unknown project" },
    });
  });
});

describe("rpc settings/connection param validation", () => {
  it("rejects non-string projectId with -32602", async () => {
    const frame = await call("settings.getAiAccess", { projectId: 123 });
    expect(frame).toMatchObject({
      type: "result",
      ok: false,
      error: { code: -32602 },
    });
  });

  it("rejects missing projectId with -32602", async () => {
    const frame = await call("connection.projectInfo", {});
    expect(frame).toMatchObject({
      type: "result",
      ok: false,
      error: { code: -32602 },
    });
  });

  it("rejects malformed model settings with -32602", async () => {
    const frame = await call("settings.updateModels", { models: {} });
    expect(frame).toMatchObject({
      type: "result",
      ok: false,
      error: { code: -32602 },
    });
  });

  it("rejects non-string theme content with -32602", async () => {
    const frame = await call("settings.updateTheme", { projectId: "p1", content: 5 });
    expect(frame).toMatchObject({
      type: "result",
      ok: false,
      error: { code: -32602 },
    });
  });
});

describe("rpc settings methods (model settings through the real port)", () => {
  let tmpDir: string;
  let filePath: string;
  let store: ModelSettingsStore;
  let sessions: {
    setDefaultModel: ReturnType<typeof vi.fn>;
    setSampling: ReturnType<typeof vi.fn>;
    setThinkingLevel: ReturnType<typeof vi.fn>;
  };
  let onRunConfigChange: (next: RunConfigChange) => void;
  let harness: DispatcherHarness;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rpc-settings-models-"));
    filePath = path.join(tmpDir, "model-settings.json");
    store = createNodeModelSettingsStore({ filePath });
    sessions = { setDefaultModel: vi.fn(), setSampling: vi.fn(), setThinkingLevel: vi.fn() };
    onRunConfigChange = createRunConfigFanout({
      listProjects: () => [{ sessions: sessions as unknown as SessionsService }],
    }).onRunConfigChange;
    harness = await mountAppGroup(settingsGlobalGroup, {
      modelSettings: createModelSettingsPort({ store, models: host.models, onRunConfigChange }),
    });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const readPersisted = () => JSON.parse(fs.readFileSync(filePath, "utf-8"));

  it("settings.getModels returns empty sanitized settings by default", async () => {
    const frame = await callMethod(harness, "settings.getModels", undefined);
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(frame.data).toEqual({
      models: {
        text: { defaultModel: "", providers: {} },
        image: { defaultModel: "", providers: {} },
      },
      customProviders: [],
    });
  });

  it("settings.updateModels round-trips settings without leaking api keys", async () => {
    const frame = await callMethod(harness, "settings.updateModels", {
      models: {
        text: {
          defaultModel: "anthropic/claude-sonnet-4",
          providers: { anthropic: { apiKey: "sk-secret" } },
          sampling: { temperature: 0.4 },
          thinkingLevel: "high",
        },
        image: { defaultModel: "", providers: {} },
      },
    });
    expect(frame).toMatchObject({ type: "result", ok: true });
    const body = frame.data as ModelSettingsResponse;
    expect(body.models.text.defaultModel).toBe("anthropic/claude-sonnet-4");
    expect(body.models.text.providers).toEqual({ anthropic: { configured: true } });
    expect(body.models.text.sampling).toEqual({ temperature: 0.4 });
    expect(body.models.text.thinkingLevel).toBe("high");
    expect(JSON.stringify(frame)).not.toContain("sk-secret");

    expect(store.get().text.providers.anthropic?.apiKey).toBe("sk-secret");
    expect(readPersisted().text.providers.anthropic.apiKey).toBe("sk-secret");
  });

  it("settings.updateModels fans the new run config out to the open projects", async () => {
    await callMethod(harness, "settings.updateModels", {
      models: {
        text: {
          defaultModel: "anthropic/claude-sonnet-4",
          sampling: { temperature: 0.4 },
          thinkingLevel: "high",
        },
        image: { defaultModel: "" },
      },
    });

    expect(sessions.setDefaultModel).toHaveBeenCalledWith("anthropic/claude-sonnet-4");
    expect(sessions.setSampling).toHaveBeenCalledWith({ temperature: 0.4 });
    expect(sessions.setThinkingLevel).toHaveBeenCalledWith("high");
  });

  it("settings.updateModels clears the key when apiKey is empty", async () => {
    await callMethod(harness, "settings.updateModels", {
      models: {
        text: { defaultModel: "m", providers: { anthropic: { apiKey: "sk-secret" } } },
        image: { defaultModel: "" },
      },
    });
    const frame = await callMethod(harness, "settings.updateModels", {
      models: {
        text: { defaultModel: "m", providers: { anthropic: { apiKey: "" } } },
        image: { defaultModel: "" },
      },
    });
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect((frame.data as ModelSettingsResponse).models.text.providers).toEqual({});
    expect(store.get().text.providers).toEqual({});
  });

  it("settings.updateModels rejects an invalid payload and leaves the store untouched", async () => {
    const frame = await callMethod(harness, "settings.updateModels", {
      models: {
        text: { defaultModel: "", thinkingLevel: "xhigh" },
        image: { defaultModel: "" },
      },
    });
    expect(frame).toMatchObject({ type: "result", ok: false, error: { code: -32602 } });
    expect(store.get()).toEqual({
      text: { defaultModel: "", providers: {} },
      image: { defaultModel: "", providers: {} },
      customProviders: [],
    });
    expect(fs.existsSync(filePath)).toBe(false);
  });
});
