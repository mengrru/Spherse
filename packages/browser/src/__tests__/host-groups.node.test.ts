import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_PROJECT_ZIP_BYTES,
  PROJECT_ZIP_ERROR_CODES,
  rpcMethodSchemas,
  type RpcCallFrame,
  type RpcResultFrame,
  type RpcServerFrame,
} from "@spherse/contracts";
import { createAgentHost, PROJECT_ZIP_LIMITS, type AgentHost, type OpenProjectHandle } from "@spherse/core";
import { ProjectConfigNotFoundError } from "@spherse/core/errors";
import { createProject } from "@spherse/core/node";
import {
  RpcDispatcher,
  type ProjectMethodIndex,
  type RpcConnectionState,
  type RpcHandlerEntry,
  type RpcLogger,
} from "@spherse/rpc/host";
import {
  attachAppRpc,
  attachProjectRpc,
  projectMethodIndex,
  type AnyRpcGroup,
  type ProjectChatHub,
  type RpcRegistry,
} from "@spherse/rpc/registry";
import { attachmentsGroup } from "../worker/methods/attachments-group.js";
import { browserProjectsGroup } from "../worker/methods/browser-projects-group.js";
import { contentUploadGroup, MAX_BROWSER_UPLOAD_BYTES } from "../worker/methods/content-upload-group.js";

const silentLogger: RpcLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

const conn: RpcConnectionState = { chatAttachment: () => undefined };

const inertHub: ProjectChatHub = {
  startDetachedRun: async () => {},
  closeRuntime: () => {},
};

const ATTACHMENTS_DIR = ".spherse/attachments";
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);

function pngBlob(bytes = PNG_BYTES): Blob {
  return new Blob([bytes], { type: "image/png" });
}

function errorOf(frame: RpcResultFrame): { code: number; message: string; data?: unknown } {
  expect(frame.ok).toBe(false);
  return frame.error!;
}

function dataOf<T>(frame: RpcResultFrame): T {
  expect(frame.ok).toBe(true);
  return frame.data as T;
}

function createCaller(options: {
  appMethods?: ReadonlyMap<string, RpcHandlerEntry>;
  projectMethods: ProjectMethodIndex;
  resolveProject(projectId: string): { methods: Map<string, RpcHandlerEntry> } | undefined;
}) {
  const dispatcher = new RpcDispatcher({
    appMethods: options.appMethods ?? new Map(),
    projectMethods: options.projectMethods,
    resolveProject: options.resolveProject,
    logger: silentLogger,
  });
  let nextId = 0;
  return {
    dispatch(method: string, params?: Record<string, unknown>): Promise<RpcResultFrame> {
      const id = (nextId += 1);
      const frames: RpcServerFrame[] = [];
      const frame: RpcCallFrame = {
        type: "call",
        id,
        method,
        ...(params === undefined ? {} : { params }),
      };
      return dispatcher.dispatchCall(frame, (sent) => frames.push(sent), conn).then(() => {
        expect(frames).toHaveLength(1);
        return frames[0] as RpcResultFrame;
      });
    },
  };
}

function expectContractParity(group: AnyRpcGroup): void {
  for (const [name, schema] of group.methodSchemas) {
    expect((rpcMethodSchemas as Record<string, { params: unknown }>)[name], `no contract map entry for ${name}`).toBeDefined();
    expect(schema.params, `params schema drift for ${name}`).toBe(
      (rpcMethodSchemas as Record<string, { params: unknown }>)[name].params,
    );
  }
}

describe("rpc-attachments on a real core project", () => {
  const projects: Array<{ host: AgentHost; root: string }> = [];

  afterEach(async () => {
    for (const project of projects.splice(0)) {
      await project.host.dispose();
      fs.rmSync(project.root, { recursive: true, force: true });
    }
  });

  async function open(): Promise<{
    root: string;
    handle: OpenProjectHandle;
    rpc: RpcRegistry;
    projectId: string;
    dispatch(method: string, params?: Record<string, unknown>): Promise<RpcResultFrame>;
  }> {
    const host = await createAgentHost();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-browser-attachments-"));
    projects.push({ host, root });
    const handle = await createProject(host.ctx, { projectRoot: root, projectName: "Attachments" });
    const rpc = await attachProjectRpc(handle, { chatHub: inertHub, groups: [attachmentsGroup] });
    const projectId = handle.project.projectId;
    const { dispatch } = createCaller({
      projectMethods: projectMethodIndex([attachmentsGroup]),
      resolveProject: (id) => (id === projectId ? rpc : undefined),
    });
    return { root, handle, rpc, projectId, dispatch };
  }

  it("is the project-level group the design assigns to the browser, with the contract map's params", () => {
    expect(attachmentsGroup.name).toBe("rpc-attachments");
    expect(attachmentsGroup.inject).toEqual(["project"]);
    expect(attachmentsGroup.optional).toBe(false);
    expect([...attachmentsGroup.methodSchemas.keys()]).toEqual(["attachments.upload"]);
    expectContractParity(attachmentsGroup);
  });

  it("registers attachments.upload through attachProjectRpc", async () => {
    const project = await open();

    expect([...project.rpc.methods.keys()]).toEqual(["attachments.upload"]);
    expect(project.rpc.channels.size).toBe(0);
  });

  it("uploads an image blob through the project write facade and reports the stored path", async () => {
    const project = await open();

    const uploaded = dataOf<{ type: string; path: string; mimeType: string; width: number; height: number; bytes: number }>(
      await project.dispatch("attachments.upload", {
        projectId: project.projectId,
        file: pngBlob(),
        width: 4,
        height: 3,
      }),
    );

    expect(uploaded).toEqual({
      type: "image",
      path: expect.stringMatching(/^\.spherse\/attachments\/\d+-[0-9a-f]{8}\.png$/),
      mimeType: "image/png",
      width: 4,
      height: 3,
      bytes: PNG_BYTES.byteLength,
    });
    const onDisk = fs.readFileSync(path.join(project.root, uploaded.path));
    expect([...onDisk]).toEqual([...PNG_BYTES]);
  });

  it("maps the image mime type onto the file extension and leaves size and dimensions out when absent", async () => {
    const project = await open();

    const uploaded = dataOf<{ path: string; mimeType: string; bytes: number }>(
      await project.dispatch("attachments.upload", {
        projectId: project.projectId,
        file: new Blob([WEBP_BYTES], { type: "image/webp" }),
      }),
    );

    expect(uploaded.path).toMatch(/^\.spherse\/attachments\/\d+-[0-9a-f]{8}\.webp$/);
    expect(uploaded.mimeType).toBe("image/webp");
    expect(uploaded.bytes).toBe(WEBP_BYTES.byteLength);
    expect(uploaded).not.toHaveProperty("width");
    expect(uploaded).not.toHaveProperty("height");
  });

  it("rejects anything that is not a small image blob, spoofed bytes, and writes nothing", async () => {
    const project = await open();

    expect(
      errorOf(await project.dispatch("attachments.upload", { projectId: project.projectId, file: "not a blob" })),
    ).toEqual({ code: -32602, message: "Invalid params for attachments.upload: file must be a Blob" });
    expect(
      errorOf(
        await project.dispatch("attachments.upload", {
          projectId: project.projectId,
          file: new Blob(["plain"], { type: "text/plain" }),
        }),
      ),
    ).toEqual({ code: -32602, message: "Unsupported media type" });
    expect(
      errorOf(
        await project.dispatch("attachments.upload", {
          projectId: project.projectId,
          file: new Blob([PNG_BYTES], { type: "image/webp" }),
        }),
      ),
    ).toEqual({ code: -32602, message: "Unsupported media type" });
    expect(
      errorOf(
        await project.dispatch("attachments.upload", {
          projectId: project.projectId,
          file: pngBlob(new Uint8Array(5 * 1024 * 1024 + 1)),
        }),
      ),
    ).toEqual({ code: -32602, message: "File too large" });
    expect(fs.existsSync(path.join(project.root, ATTACHMENTS_DIR))).toBe(false);
  });

  it("routes by projectId before running the handler", async () => {
    const project = await open();

    expect(errorOf(await project.dispatch("attachments.upload", { projectId: "nobody", file: "not a blob" }))).toEqual({
      code: 100,
      message: "Unknown project: nobody",
    });
    expect(errorOf(await project.dispatch("attachments.upload"))).toEqual({
      code: -32602,
      message: "Invalid params for attachments.upload",
    });
  });

  it("uploads an arbitrary file attachment when kind is file and preserves filename and raw bytes", async () => {
    const project = await open();
    const payload = new TextEncoder().encode("%PDF-1.7 browser file");

    const uploaded = dataOf<{ type: string; path: string; mimeType: string; name?: string; bytes: number }>(
      await project.dispatch("attachments.upload", {
        projectId: project.projectId,
        kind: "file",
        filename: "report.pdf",
        file: new Blob([payload], { type: "application/octet-stream" }),
      }),
    );

    expect(uploaded).toEqual({
      type: "file",
      path: expect.stringMatching(/^\.spherse\/attachments\/\d+-[0-9a-f]{8}\.pdf$/),
      mimeType: "application/pdf",
      name: "report.pdf",
      bytes: payload.byteLength,
    });
    expect(uploaded).not.toHaveProperty("width");
    expect(uploaded).not.toHaveProperty("height");
    expect(fs.readFileSync(path.join(project.root, uploaded.path), "utf8")).toBe("%PDF-1.7 browser file");

    const tooLargeFile = new Blob(["x"], { type: "application/pdf" });
    Object.defineProperty(tooLargeFile, "size", { value: MAX_BROWSER_UPLOAD_BYTES + 1 });
    expect(
      errorOf(
        await project.dispatch("attachments.upload", {
          projectId: project.projectId,
          kind: "file",
          filename: "huge.pdf",
          file: tooLargeFile,
        }),
      ),
    ).toEqual({ code: -32602, message: "File too large (max 20 MB)" });
  });
});

describe("rpc-browser-projects on a real agent host", () => {
  const hosts: AgentHost[] = [];

  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.dispose();
  });

  function registryPort() {
    return {
      createProject: vi.fn(async (name: string) => `id-${name}`),
      importProject: vi.fn(async (_zipBytes: Uint8Array, options?: { filename?: string }) => ({
        projectId: "id-imported",
        projectRoot: "/projects/imported",
        name: options?.filename ?? "Imported",
      })),
      removeProject: vi.fn(async () => {}),
      deleteProject: vi.fn(async () => ({})),
    };
  }

  async function mount(
    port: {
      createProject(name: string): Promise<string>;
      importProject(
        zipBytes: Uint8Array,
        options?: { filename?: string },
      ): Promise<{ projectId: string; projectRoot: string; name: string }>;
      removeProject(id: string): Promise<void>;
      deleteProject(id: string): Promise<{ cleanupDeferred?: boolean }>;
    } = registryPort(),
  ) {
    const host = await createAgentHost();
    hosts.push(host);
    const rpc = await attachAppRpc(host.ctx, { groups: [browserProjectsGroup], config: port });
    const resolveProject = vi.fn(() => undefined);
    const { dispatch } = createCaller({
      appMethods: rpc.methods,
      projectMethods: projectMethodIndex([attachmentsGroup]),
      resolveProject,
    });
    return { host, rpc, resolveProject, dispatch };
  }

  it("keeps MAX_PROJECT_ZIP_BYTES aligned with PROJECT_ZIP_LIMITS.maxZipBytes", () => {
    expect(MAX_PROJECT_ZIP_BYTES).toBe(PROJECT_ZIP_LIMITS.maxZipBytes);
  });

  it("is the host-level group the design assigns to the browser, with the contract map's params", () => {
    expect(browserProjectsGroup.name).toBe("rpc-browser-projects");
    expect(browserProjectsGroup.inject).toBeUndefined();
    expect(browserProjectsGroup.optional).toBe(false);
    expect([...browserProjectsGroup.methodSchemas.keys()]).toEqual([
      "browser.createProject",
      "browser.importProject",
      "browser.removeProject",
      "browser.deleteProject",
    ]);
    expectContractParity(browserProjectsGroup);
  });

  it("together with rpc-attachments and rpc-content-upload makes up exactly the six browser-only methods of the contract map", () => {
    const browserOnly = [attachmentsGroup, contentUploadGroup, browserProjectsGroup].flatMap((group) => [
      ...group.methodSchemas.keys(),
    ]);

    expect([...browserOnly].sort()).toEqual(
      [
        "attachments.upload",
        "browser.createProject",
        "browser.deleteProject",
        "browser.importProject",
        "browser.removeProject",
        "content.upload",
      ].sort(),
    );
  });

  it("creates, imports, removes, and deletes projects through the injected registry", async () => {
    const port = registryPort();
    const harness = await mount(port);

    expect([...harness.rpc.methods.keys()]).toEqual([
      "browser.createProject",
      "browser.importProject",
      "browser.removeProject",
      "browser.deleteProject",
    ]);
    expect(dataOf(await harness.dispatch("browser.createProject", { name: "demo" }))).toEqual({ projectId: "id-demo" });
    expect(port.createProject).toHaveBeenCalledTimes(1);
    expect(port.createProject).toHaveBeenCalledWith("demo");

    expect(
      dataOf(
        await harness.dispatch("browser.createProject", {
          name: "快速开始",
          template: "quickstart",
          locale: "zh-CN",
        }),
      ),
    ).toEqual({ projectId: "id-快速开始" });
    expect(port.createProject).toHaveBeenLastCalledWith("快速开始", {
      template: "quickstart",
      locale: "zh-CN",
    });

    const file = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "demo.zip", { type: "application/zip" });
    expect(dataOf(await harness.dispatch("browser.importProject", { file }))).toEqual({
      projectId: "id-imported",
      projectRoot: "/projects/imported",
      name: "demo.zip",
    });
    expect(port.importProject).toHaveBeenCalledTimes(1);
    expect(port.importProject).toHaveBeenCalledWith(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
      filename: "demo.zip",
    });

    expect(dataOf(await harness.dispatch("browser.removeProject", { projectId: "id-demo" }))).toEqual({ ok: true });
    expect(port.removeProject).toHaveBeenCalledTimes(1);
    expect(port.removeProject).toHaveBeenCalledWith("id-demo");

    expect(dataOf(await harness.dispatch("browser.deleteProject", { projectId: "id-demo" }))).toEqual({ ok: true });
    expect(port.deleteProject).toHaveBeenCalledTimes(1);
    expect(port.deleteProject).toHaveBeenCalledWith("id-demo");

    port.deleteProject.mockResolvedValueOnce({ cleanupDeferred: true });
    expect(dataOf(await harness.dispatch("browser.deleteProject", { projectId: "id-deferred" }))).toEqual({
      ok: true,
      cleanupDeferred: true,
    });
  });

  it("validates browser.importProject input and maps missing config, size limit, and quota errors", async () => {
    const port = registryPort();
    const harness = await mount(port);

    expect(errorOf(await harness.dispatch("browser.importProject", { file: "not-a-blob" }))).toEqual({
      code: -32602,
      message: "Invalid params for browser.importProject: file must be a Blob",
    });
    expect(errorOf(await harness.dispatch("browser.importProject", { file: new Blob([]) }))).toEqual({
      code: -32602,
      message: "Project ZIP file is empty",
    });

    const oversized = new Blob(["x"]);
    Object.defineProperty(oversized, "size", { value: MAX_PROJECT_ZIP_BYTES + 1 });
    expect(errorOf(await harness.dispatch("browser.importProject", { file: oversized }))).toEqual({
      code: -32602,
      message: "Project ZIP exceeds size limit (max 100 MB)",
      data: { code: PROJECT_ZIP_ERROR_CODES.FILE_TOO_LARGE },
    });

    port.importProject.mockRejectedValueOnce(new ProjectConfigNotFoundError("missing .spherse/project.yaml"));
    expect(
      errorOf(await harness.dispatch("browser.importProject", { file: new Blob(["abc"]), filename: "bad.zip" })),
    ).toEqual({
      code: -32602,
      message: "missing .spherse/project.yaml",
      data: { code: PROJECT_ZIP_ERROR_CODES.MISSING_PROJECT_CONFIG },
    });

    port.importProject.mockRejectedValueOnce(Object.assign(new Error("quota"), { name: "QuotaExceededError" }));
    expect(
      errorOf(await harness.dispatch("browser.importProject", { file: new Blob(["abc"]) })),
    ).toEqual({
      code: 102,
      message: "Browser storage quota exceeded",
      data: { code: PROJECT_ZIP_ERROR_CODES.QUOTA_EXCEEDED },
    });
  });

  it("stays host-level even though removeProject and deleteProject carry a projectId", async () => {
    const harness = await mount();

    await harness.dispatch("browser.removeProject", { projectId: "nobody" });
    await harness.dispatch("browser.deleteProject", { projectId: "nobody" });
    await harness.dispatch("browser.createProject", { name: "demo", projectId: "nobody" });

    expect(harness.resolveProject).not.toHaveBeenCalled();
    expect(harness.rpc.channels.size).toBe(0);
  });

  it("rejects malformed params with -32602 without touching the registry", async () => {
    const port = registryPort();
    const harness = await mount(port);

    for (const [method, params] of [
      ["browser.createProject", { name: "" }],
      ["browser.createProject", { name: "   " }],
      ["browser.createProject", { name: "bad\nname" }],
      ["browser.createProject", { name: "x".repeat(65) }],
      ["browser.createProject", { name: "🚀".repeat(65) }],
      ["browser.createProject", { name: 42 }],
      ["browser.removeProject", { projectId: 7 }],
      ["browser.removeProject", {}],
      ["browser.deleteProject", { projectId: "" }],
      ["browser.deleteProject", { projectId: 7 }],
      ["browser.deleteProject", {}],
      ["browser.deleteProject", { projectId: "id-demo", extra: true }],
    ] as const) {
      expect(errorOf(await harness.dispatch(method, { ...params })), `${method} ${JSON.stringify(params)}`).toEqual({
        code: -32602,
        message: `Invalid params for ${method}`,
      });
    }
    expect(errorOf(await harness.dispatch("browser.createProject"))).toEqual({
      code: -32602,
      message: "Invalid params for browser.createProject",
    });
    expect(port.createProject).not.toHaveBeenCalled();
    expect(port.removeProject).not.toHaveBeenCalled();
    expect(port.deleteProject).not.toHaveBeenCalled();

    const emojiName = "🚀".repeat(64);
    expect(dataOf(await harness.dispatch("browser.createProject", { name: `  ${emojiName}  ` }))).toEqual({
      projectId: `id-${emojiName}`,
    });
    expect(port.createProject).toHaveBeenCalledWith(emojiName);
  });

  it("surfaces registry failures as -32603 and keeps serving afterwards", async () => {
    const port = registryPort();
    const harness = await mount(port);
    port.createProject.mockRejectedValueOnce(new Error("registry write failed"));

    expect(errorOf(await harness.dispatch("browser.createProject", { name: "boom" }))).toEqual({
      code: -32603,
      message: "registry write failed",
    });
    expect(dataOf(await harness.dispatch("browser.createProject", { name: "demo" }))).toEqual({ projectId: "id-demo" });
  });

  it("empties the method table once the host is disposed", async () => {
    const harness = await mount();

    await harness.host.dispose();

    expect(harness.rpc.methods.size).toBe(0);
  });
});

describe("rpc-content-upload on a real core project", () => {
  const projects: Array<{ host: AgentHost; root: string }> = [];

  afterEach(async () => {
    for (const project of projects.splice(0)) {
      await project.host.dispose();
      fs.rmSync(project.root, { recursive: true, force: true });
    }
  });

  async function open() {
    const host = await createAgentHost();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-browser-upload-"));
    projects.push({ host, root });
    const handle = await createProject(host.ctx, { projectRoot: root, projectName: "Upload" });
    const rpc = await attachProjectRpc(handle, { chatHub: inertHub, groups: [contentUploadGroup] });
    const projectId = handle.project.projectId;
    const { dispatch } = createCaller({
      projectMethods: projectMethodIndex([contentUploadGroup]),
      resolveProject: (id) => (id === projectId ? rpc : undefined),
    });
    return { root, handle, rpc, projectId, dispatch };
  }

  it("is the project-level upload group with exact contract params", () => {
    expect(contentUploadGroup.name).toBe("rpc-content-upload");
    expect(contentUploadGroup.inject).toEqual(["project"]);
    expect(contentUploadGroup.optional).toBe(false);
    expect([...contentUploadGroup.methodSchemas.keys()]).toEqual(["content.upload"]);
    expectContractParity(contentUploadGroup);
  });

  it("uploads to root and subdirectories, deduplicates conflicts, and resolves File.name", async () => {
    const project = await open();
    fs.mkdirSync(path.join(project.root, "docs"));

    const first = dataOf<{ path: string; bytes: number; renamed: boolean }>(
      await project.dispatch("content.upload", {
        projectId: project.projectId,
        file: new File(["hello"], "note.txt", { type: "text/plain" }),
      }),
    );
    expect(first).toEqual({ path: "note.txt", bytes: 5, renamed: false });

    const second = dataOf<{ path: string; bytes: number; renamed: boolean }>(
      await project.dispatch("content.upload", {
        projectId: project.projectId,
        file: new Blob(["second"]),
        filename: "NOTE.TXT",
      }),
    );
    expect(second).toEqual({ path: "NOTE (1).TXT", bytes: 6, renamed: true });

    const nested = dataOf<{ path: string; bytes: number; renamed: boolean }>(
      await project.dispatch("content.upload", {
        projectId: project.projectId,
        dirPath: "docs",
        file: new Blob([PNG_BYTES], { type: "image/png" }),
        filename: "pic.png",
      }),
    );
    expect(nested).toEqual({ path: "docs/pic.png", bytes: PNG_BYTES.byteLength, renamed: false });
    expect([...fs.readFileSync(path.join(project.root, "docs/pic.png"))]).toEqual([...PNG_BYTES]);
  });

  it("rejects files over 20 MB with code file_too_large before reading arrayBuffer", async () => {
    const project = await open();
    const oversized = new Blob(["x"]);
    Object.defineProperty(oversized, "size", { value: MAX_BROWSER_UPLOAD_BYTES + 1 });
    const arrayBufferSpy = vi.spyOn(oversized, "arrayBuffer");

    expect(
      errorOf(
        await project.dispatch("content.upload", {
          projectId: project.projectId,
          file: oversized,
          filename: "big.bin",
        }),
      ),
    ).toEqual({
      code: -32602,
      message: "File too large (max 20 MB)",
      data: { code: "file_too_large" },
    });
    expect(arrayBufferSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(project.root, "big.bin"))).toBe(false);
  });

  it("rejects non-Blob, invalid filenames, missing dirs, file targets, .spherse, and unknown projects", async () => {
    const project = await open();
    fs.mkdirSync(path.join(project.root, ".spherse/attachments"), { recursive: true });
    fs.mkdirSync(path.join(project.root, ".spherse/skills"), { recursive: true });
    fs.writeFileSync(path.join(project.root, "existing.txt"), "x");

    expect(
      errorOf(await project.dispatch("content.upload", { projectId: project.projectId, file: "nope", filename: "a.txt" })),
    ).toEqual({ code: -32602, message: "Invalid params for content.upload: file must be a Blob" });

    const badNameBlob = new Blob(["x"]);
    const badNameSpy = vi.spyOn(badNameBlob, "arrayBuffer");
    expect(
      errorOf(
        await project.dispatch("content.upload", {
          projectId: project.projectId,
          file: badNameBlob,
          filename: "a:b.txt",
        }),
      ),
    ).toEqual({ code: -32602, message: "Invalid file name" });
    expect(badNameSpy).not.toHaveBeenCalled();

    expect(
      errorOf(
        await project.dispatch("content.upload", {
          projectId: project.projectId,
          dirPath: "missing-dir",
          file: new Blob(["x"]),
          filename: "a.txt",
        }),
      ),
    ).toEqual({ code: 100, message: "Target directory not found" });

    expect(
      errorOf(
        await project.dispatch("content.upload", {
          projectId: project.projectId,
          dirPath: "existing.txt",
          file: new Blob(["x"]),
          filename: "a.txt",
        }),
      ),
    ).toEqual({ code: -32602, message: "Target is not a directory" });

    for (const dirPath of [".spherse", ".spherse/attachments", ".spherse/skills", ".Spherse/skills", "../outside"]) {
      expect(
        errorOf(
          await project.dispatch("content.upload", {
            projectId: project.projectId,
            dirPath,
            file: new Blob(["x"]),
            filename: "x.txt",
          }),
        ),
        dirPath,
      ).toMatchObject({ code: 101 });
    }

    expect(
      errorOf(
        await project.dispatch("content.upload", {
          projectId: "nobody",
          file: new Blob(["x"]),
          filename: "a.txt",
        }),
      ),
    ).toEqual({ code: 100, message: "Unknown project: nobody" });
  });

  it("maps QuotaExceededError to AppInvalidState with a clear message", async () => {
    const project = await open();
    const quotaErr = Object.assign(new Error("quota full"), { name: "QuotaExceededError" });
    vi.spyOn(project.handle.project, "uploadFile").mockRejectedValueOnce(quotaErr);

    expect(
      errorOf(
        await project.dispatch("content.upload", {
          projectId: project.projectId,
          file: new Blob(["x"]),
          filename: "quota.bin",
        }),
      ),
    ).toEqual({ code: 102, message: "Browser storage quota exceeded" });
  });
});
