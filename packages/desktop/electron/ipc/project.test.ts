import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserWindow } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { dialogMock, unsafeMock, serverMock, translateMock, settingsMock, openFilePathMock } = vi.hoisted(() => {
  const dialogMock = {
    showMessageBox: vi.fn(),
    showOpenDialog: vi.fn(),
    showSaveDialog: vi.fn(),
  };
  const unsafeMock = {
    isInsideUnsafeZone: vi.fn(),
  };
  const serverMock = {
    registerProject: vi.fn(),
    unregisterProject: vi.fn(),
    getServerPort: vi.fn(),
    setProjectLastOpened: vi.fn(),
    getRegisteredProjectName: vi.fn(),
  };
  const translateMock = vi.fn(
    (_locale: string, key: string, params?: Record<string, string | number>) => {
      if (key === "project.unsafeLocation.namesSeparator") return "、";
      return params ? `${key}:${String(params.names)}` : key;
    },
  );
  const settingsMock = {
    openProjects: [] as Array<{ id: string; path: string; name: string; lastOpened: string }>,
    addOpenProject: vi.fn(),
    updateOpenProjectName: vi.fn(),
  };
  const openFilePathMock = vi.fn((_filePath: string, _projectRoots: string[]) => true);
  return { dialogMock, unsafeMock, serverMock, translateMock, settingsMock, openFilePathMock };
});

const handlers = new Map<string, (...args: unknown[]) => unknown>();

vi.mock("electron", () => ({
  ipcMain: {
    handle: vi.fn((channel: string, fn: (...args: unknown[]) => unknown) => {
      handlers.set(channel, fn);
    }),
  },
  dialog: dialogMock,
  shell: {
    openPath: vi.fn(async () => ""),
    openExternal: vi.fn(async () => undefined),
  },
}));

vi.mock("../unsafe-location.js", () => unsafeMock);

vi.mock("../server.js", () => serverMock);

vi.mock("../settings.js", () => ({
  getOpenProjects: () => settingsMock.openProjects,
  addOpenProject: (...args: unknown[]) => settingsMock.addOpenProject(...args),
  updateOpenProjectName: (...args: unknown[]) => settingsMock.updateOpenProjectName(...args),
  removeOpenProject: () => undefined,
  setLastActiveProject: () => undefined,
  getLastActiveProject: () => null,
  getLocale: () => "zh-CN",
  bumpLastOpenedById: () => null,
}));

vi.mock("./open-file-path.js", () => ({
  isInsideAnyOpenProject: (filePath: string, projectRoots: string[]) =>
    openFilePathMock(filePath, projectRoots),
}));

vi.mock("@spherse/i18n", () => ({
  translate: translateMock,
  normalizeLocale: (locale: string) => locale,
}));

import { confirmUnsafeLocation, registerProjectIpc } from "./project.js";

const mainFrame = { id: 1 };
const webContents = { mainFrame };
const win = { id: 1, isDestroyed: () => false, webContents } as unknown as BrowserWindow;
const mainFrameEvent = { sender: webContents, senderFrame: mainFrame };

registerProjectIpc(() => win);

async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  const fn = handlers.get(channel);
  if (!fn) throw new Error(`no handler registered for ${channel}`);
  return await fn(mainFrameEvent, ...args);
}

beforeEach(() => {
  handlers.clear();
  dialogMock.showMessageBox.mockReset();
  dialogMock.showOpenDialog.mockReset();
  dialogMock.showSaveDialog.mockReset();
  unsafeMock.isInsideUnsafeZone.mockReset();
  unsafeMock.isInsideUnsafeZone.mockReturnValue(false);
  serverMock.registerProject.mockReset();
  serverMock.getRegisteredProjectName.mockReset();
  settingsMock.openProjects = [];
  settingsMock.addOpenProject.mockReset();
  settingsMock.updateOpenProjectName.mockReset();
  translateMock.mockClear();
  openFilePathMock.mockReset();
  openFilePathMock.mockReturnValue(true);
  delete process.env.SPHERSE_E2E_DIALOG_RESPONSE;
  delete process.env.SPHERSE_E2E_SELECT_DIRECTORY;
  delete process.env.SPHERSE_E2E_SAVE_DIALOG_PATH;
  (globalThis as { __spherseTestDialogs?: unknown }).__spherseTestDialogs = undefined;
  registerProjectIpc(() => win);
});

describe("confirmUnsafeLocation", () => {
  it("returns true without a dialog when the path is safe", async () => {
    unsafeMock.isInsideUnsafeZone.mockReturnValue(false);
    await expect(confirmUnsafeLocation("/safe/proj", win)).resolves.toBe(true);
    expect(dialogMock.showMessageBox).not.toHaveBeenCalled();
  });

  it("shows a warning dialog with cancel as default and maps decline to false", async () => {
    unsafeMock.isInsideUnsafeZone.mockReturnValue(true);
    dialogMock.showMessageBox.mockResolvedValue({ response: 1 });
    await expect(confirmUnsafeLocation("/unsafe/proj", win)).resolves.toBe(false);
    expect(dialogMock.showMessageBox).toHaveBeenCalledWith(win, expect.objectContaining({
      type: "warning",
      buttons: ["project.unsafeLocation.openAnyway", "common.cancel"],
      defaultId: 1,
      cancelId: 1,
    }));
  });

  it("maps confirm to true", async () => {
    unsafeMock.isInsideUnsafeZone.mockReturnValue(true);
    dialogMock.showMessageBox.mockResolvedValue({ response: 0 });
    await expect(confirmUnsafeLocation("/unsafe/proj", win)).resolves.toBe(true);
  });

  it("falls back to the parentless overload when the window is missing", async () => {
    unsafeMock.isInsideUnsafeZone.mockReturnValue(true);
    dialogMock.showMessageBox.mockResolvedValue({ response: 1 });
    await expect(confirmUnsafeLocation("/unsafe/proj", null)).resolves.toBe(false);
    expect(dialogMock.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ type: "warning" }));
  });
});

describe("open-project guard", () => {
  it("registers the project when the path is safe", async () => {
    serverMock.registerProject.mockResolvedValue({ projectId: "pid-1" });
    await expect(invoke("open-project", "/safe/proj")).resolves.toEqual({ projectId: "pid-1" });
    expect(serverMock.registerProject).toHaveBeenCalledWith("/safe/proj", { lastOpened: expect.any(String) });
    expect(dialogMock.showMessageBox).not.toHaveBeenCalled();
  });

  it("returns null without registering when the user declines the unsafe location", async () => {
    unsafeMock.isInsideUnsafeZone.mockReturnValue(true);
    dialogMock.showMessageBox.mockResolvedValue({ response: 1 });
    await expect(invoke("open-project", "/unsafe/proj")).resolves.toBeNull();
    expect(serverMock.registerProject).not.toHaveBeenCalled();
  });

  it("registers the project when the user confirms the unsafe location", async () => {
    unsafeMock.isInsideUnsafeZone.mockReturnValue(true);
    dialogMock.showMessageBox.mockResolvedValue({ response: 0 });
    serverMock.registerProject.mockResolvedValue({ projectId: "pid-1" });
    await expect(invoke("open-project", "/unsafe/proj")).resolves.toEqual({ projectId: "pid-1" });
    expect(serverMock.registerProject).toHaveBeenCalledWith("/unsafe/proj", { lastOpened: expect.any(String) });
  });
});

describe("restore-projects startup warning", () => {
  beforeEach(() => {
    settingsMock.openProjects = [
      { id: "a", path: "/unsafe/p1", name: "p1", lastOpened: "2026-01-02T00:00:00.000Z" },
      { id: "b", path: "/safe/p2", name: "p2", lastOpened: "2026-01-01T00:00:00.000Z" },
    ];
    serverMock.registerProject.mockImplementation(async (root: string) => ({
      projectId: `pid-${root}`,
    }));
    unsafeMock.isInsideUnsafeZone.mockImplementation((p: unknown) => p === "/unsafe/p1");
    dialogMock.showMessageBox.mockResolvedValue({ response: 0 });
  });

  it("shows a one-time warning listing unsafe restored projects", async () => {
    const result = await invoke("restore-projects");
    expect(result).toHaveLength(2);
    expect(dialogMock.showMessageBox).toHaveBeenCalledTimes(1);
    expect(dialogMock.showMessageBox).toHaveBeenCalledWith(
      win,
      expect.objectContaining({
        type: "warning",
        detail: "project.unsafeLocation.startupMessage:p1",
        buttons: ["project.unsafeLocation.acknowledge"],
      }),
    );
  });

  it("does not warn again on subsequent restores in the same session", async () => {
    await invoke("restore-projects");
    dialogMock.showMessageBox.mockClear();
    await invoke("restore-projects");
    expect(dialogMock.showMessageBox).not.toHaveBeenCalled();
  });

  it("skips the warning when no restored project is unsafe", async () => {
    unsafeMock.isInsideUnsafeZone.mockReturnValue(false);
    await invoke("restore-projects");
    expect(dialogMock.showMessageBox).not.toHaveBeenCalled();
  });

  it("does not warn when the dialog fails and retries on the next restore", async () => {
    dialogMock.showMessageBox.mockRejectedValueOnce(new Error("dialog failed"));
    await invoke("restore-projects");
    expect(dialogMock.showMessageBox).toHaveBeenCalledTimes(1);
    dialogMock.showMessageBox.mockResolvedValue({ response: 0 });
    await invoke("restore-projects");
    expect(dialogMock.showMessageBox).toHaveBeenCalledTimes(2);
  });

  it("warns only once when restores run concurrently before the dialog resolves", async () => {
    const first = invoke("restore-projects");
    const second = invoke("restore-projects");
    await Promise.all([first, second]);
    expect(dialogMock.showMessageBox).toHaveBeenCalledTimes(1);
  });

  it("joins multiple unsafe project names with the locale separator", async () => {
    settingsMock.openProjects = [
      { id: "a", path: "/unsafe/p1", name: "p1", lastOpened: "2026-01-02T00:00:00.000Z" },
      { id: "b", path: "/unsafe/p2", name: "p2", lastOpened: "2026-01-01T00:00:00.000Z" },
    ];
    unsafeMock.isInsideUnsafeZone.mockReturnValue(true);
    await invoke("restore-projects");
    expect(dialogMock.showMessageBox).toHaveBeenCalledWith(
      win,
      expect.objectContaining({
        detail: "project.unsafeLocation.startupMessage:p1、p2",
      }),
    );
  });

  it("rejects IPC when the window is missing", async () => {
    registerProjectIpc(() => null);
    await expect(invoke("restore-projects")).rejects.toThrow("main window unavailable");
  });

  it("still warns later when the first restore had no unsafe projects", async () => {
    unsafeMock.isInsideUnsafeZone.mockReturnValue(false);
    await invoke("restore-projects");
    expect(dialogMock.showMessageBox).not.toHaveBeenCalled();
    unsafeMock.isInsideUnsafeZone.mockReturnValue(true);
    await invoke("restore-projects");
    expect(dialogMock.showMessageBox).toHaveBeenCalledTimes(1);
  });

  it("returns live project.yaml name on restore-projects and syncs stale electron-store cache", async () => {
    settingsMock.openProjects = [
      { id: "old-id", path: "/safe/folder-a", name: "folder-a", lastOpened: "2026-01-02T00:00:00.000Z" },
    ];
    serverMock.registerProject.mockResolvedValue({ projectId: "live-id", name: "My Custom Space" });
    unsafeMock.isInsideUnsafeZone.mockReturnValue(false);

    const result = await invoke("restore-projects");
    expect(result).toEqual([
      { id: "live-id", path: "/safe/folder-a", name: "My Custom Space", lastOpened: "2026-01-02T00:00:00.000Z" },
    ]);
    expect(settingsMock.updateOpenProjectName).toHaveBeenCalledWith(
      "live-id",
      "My Custom Space",
      "/safe/folder-a",
    );
  });

  it("add-open-project uses valid provided name or falls back to registered project name", async () => {
    serverMock.getRegisteredProjectName.mockReturnValue("From Server");

    await invoke("add-open-project", "p1", "/safe/folder-a", "  Custom Name  ");
    expect(settingsMock.addOpenProject).toHaveBeenCalledWith("p1", "/safe/folder-a", "Custom Name");

    await invoke("add-open-project", "p1", "/safe/folder-a", "   ");
    expect(settingsMock.addOpenProject).toHaveBeenCalledWith("p1", "/safe/folder-a", "From Server");
  });
});

describe("forced dialog seam (SPHERSE_E2E_DIALOG_RESPONSE)", () => {
  function recordedDialogs(): Array<{ kind: string; detail: string }> {
    const g = globalThis as { __spherseTestDialogs?: Array<{ kind: string; detail: string }> };
    return g.__spherseTestDialogs ?? [];
  }

  it("confirmUnsafeLocation records the entry and maps response 1 to decline without showing a dialog", async () => {
    unsafeMock.isInsideUnsafeZone.mockReturnValue(true);
    process.env.SPHERSE_E2E_DIALOG_RESPONSE = "1";
    await expect(confirmUnsafeLocation("/unsafe/proj", win)).resolves.toBe(false);
    expect(dialogMock.showMessageBox).not.toHaveBeenCalled();
    expect(recordedDialogs()).toEqual([
      { kind: "confirmUnsafeLocation", detail: "project.unsafeLocation.message" },
    ]);
  });

  it("confirmUnsafeLocation maps response 0 to confirm", async () => {
    unsafeMock.isInsideUnsafeZone.mockReturnValue(true);
    process.env.SPHERSE_E2E_DIALOG_RESPONSE = "0";
    await expect(confirmUnsafeLocation("/unsafe/proj", win)).resolves.toBe(true);
    expect(dialogMock.showMessageBox).not.toHaveBeenCalled();
  });

  it("startup warning records the joined names via the seam", async () => {
    settingsMock.openProjects = [
      { id: "a", path: "/unsafe/p1", name: "p1", lastOpened: "2026-01-01T00:00:00.000Z" },
    ];
    serverMock.registerProject.mockResolvedValue({ projectId: "pid-1" });
    unsafeMock.isInsideUnsafeZone.mockReturnValue(true);
    process.env.SPHERSE_E2E_DIALOG_RESPONSE = "0";
    await invoke("restore-projects");
    expect(dialogMock.showMessageBox).not.toHaveBeenCalled();
    expect(recordedDialogs()).toEqual([
      { kind: "startupUnsafeWarning", detail: "project.unsafeLocation.startupMessage:p1" },
    ]);
  });
});

describe("select directory seam (SPHERSE_E2E_SELECT_DIRECTORY)", () => {
  it("returns the injected directory without showing a dialog", async () => {
    process.env.SPHERSE_E2E_SELECT_DIRECTORY = "/tmp/e2e-dest";
    await expect(invoke("select-directory")).resolves.toBe("/tmp/e2e-dest");
    expect(dialogMock.showOpenDialog).not.toHaveBeenCalled();
  });

  it("falls back to the native dialog when the env is unset", async () => {
    dialogMock.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ["/tmp/native"] });
    await expect(invoke("select-directory")).resolves.toBe("/tmp/native");
    expect(dialogMock.showOpenDialog).toHaveBeenCalledTimes(1);
  });

  it("returns null when the native dialog is canceled", async () => {
    dialogMock.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
    await expect(invoke("select-directory")).resolves.toBeNull();
  });
});

describe("download-file", () => {
  let tmpDir: string;
  let sourcePath: string;
  let targetPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-dl-"));
    sourcePath = path.join(tmpDir, "data.bin");
    targetPath = path.join(tmpDir, "out", "copy.bin");
    fs.writeFileSync(sourcePath, Buffer.from([0x00, 0x01, 0xff]));
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("rejects when the source is not inside an open project", async () => {
    openFilePathMock.mockReturnValue(false);
    await expect(invoke("download-file", sourcePath)).rejects.toThrow("not inside an open project");
    expect(dialogMock.showSaveDialog).not.toHaveBeenCalled();
  });

  it("resolves without copying when the save dialog is canceled", async () => {
    dialogMock.showSaveDialog.mockResolvedValue({ canceled: true, filePaths: [] });
    await expect(invoke("download-file", sourcePath)).resolves.toBeUndefined();
    expect(fs.existsSync(targetPath)).toBe(false);
  });

  it("copies the original bytes to the chosen target with the basename as default", async () => {
    dialogMock.showSaveDialog.mockResolvedValue({ canceled: false, filePath: targetPath });
    await expect(invoke("download-file", sourcePath)).resolves.toBeUndefined();
    expect(dialogMock.showSaveDialog).toHaveBeenCalledWith(win, { defaultPath: "data.bin" });
    expect(fs.readFileSync(targetPath).equals(Buffer.from([0x00, 0x01, 0xff]))).toBe(true);
  });

  it("uses sanitized basename of suggestedFilename as defaultPath when provided", async () => {
    dialogMock.showSaveDialog.mockResolvedValue({ canceled: false, filePath: targetPath });
    await expect(invoke("download-file", sourcePath, "../../subdir/Q4 Report.pdf")).resolves.toBeUndefined();
    expect(dialogMock.showSaveDialog).toHaveBeenCalledWith(win, { defaultPath: "Q4 Report.pdf" });

    dialogMock.showSaveDialog.mockClear();
    await expect(invoke("download-file", sourcePath, "invoice\u202Efdp.exe\r\n")).resolves.toBeUndefined();
    expect(dialogMock.showSaveDialog).toHaveBeenCalledWith(win, { defaultPath: "invoicefdp.exe" });

    dialogMock.showSaveDialog.mockClear();
    await expect(invoke("download-file", sourcePath, "..")).resolves.toBeUndefined();
    expect(dialogMock.showSaveDialog).toHaveBeenCalledWith(win, { defaultPath: "data.bin" });
  });

  it("copies to the seam target without showing a dialog", async () => {
    process.env.SPHERSE_E2E_SAVE_DIALOG_PATH = targetPath;
    await expect(invoke("download-file", sourcePath)).resolves.toBeUndefined();
    expect(dialogMock.showSaveDialog).not.toHaveBeenCalled();
    expect(fs.existsSync(targetPath)).toBe(true);
  });

  it("rejects when the source file is missing", async () => {
    process.env.SPHERSE_E2E_SAVE_DIALOG_PATH = targetPath;
    fs.rmSync(sourcePath);
    await expect(invoke("download-file", sourcePath)).rejects.toThrow();
  });

  it("rejects when the window is gone", async () => {
    registerProjectIpc(() => null);
    await expect(invoke("download-file", sourcePath)).rejects.toThrow("main window unavailable");
    expect(dialogMock.showSaveDialog).not.toHaveBeenCalled();
    expect(fs.existsSync(targetPath)).toBe(false);
  });
});

describe("open-project-folder", () => {
  it("rejects paths that are not in the open projects list", async () => {
    settingsMock.openProjects = [
      { id: "p1", path: "/safe/project", name: "p1", lastOpened: "2026-01-01T00:00:00.000Z" },
    ];
    await expect(invoke("open-project-folder", "/Applications/Calculator.app")).rejects.toThrow(
      "not an open project",
    );
  });

  it("opens the stored project path when matched", async () => {
    const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-open-folder-"));
    try {
      settingsMock.openProjects = [
        { id: "p1", path: tmpProject, name: "p1", lastOpened: "2026-01-01T00:00:00.000Z" },
      ];
      await expect(invoke("open-project-folder", tmpProject)).resolves.toBeUndefined();
    } finally {
      fs.rmSync(tmpProject, { recursive: true, force: true });
    }
  });
});
