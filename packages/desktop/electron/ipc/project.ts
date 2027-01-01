import { dialog, shell } from "electron";
import type { BrowserWindow } from "electron";
import fs from "node:fs/promises";
import path from "node:path";
import { isInsideAnyOpenProject } from "./open-file-path.js";
import { handleMainFrameIpc } from "./guard.js";
import { isInsideUnsafeZone } from "../unsafe-location.js";
import { translate, normalizeLocale } from "@spherse/i18n";
import {
  registerProject,
  unregisterProject,
  getServerPort,
  setProjectLastOpened,
  getRegisteredProjectName,
} from "../server.js";
import {
  getOpenProjects,
  addOpenProject,
  updateOpenProjectName,
  removeOpenProject,
  setLastActiveProject,
  getLastActiveProject,
  getLocale,
  bumpLastOpenedById,
} from "../settings.js";

const MAX_SUGGESTED_FILENAME_UTF16_UNITS = 200;

function sanitizeSuggestedFilename(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const base = path.basename(raw.replace(/\\/g, "/"));
  let stripped = "";
  for (const ch of base) {
    const code = ch.codePointAt(0)!;
    if (code < 0x20 || code === 0x7f) continue;
    if ((code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) continue;
    stripped += ch;
  }
  const cleaned = stripped.replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return "";
  if (cleaned.length <= MAX_SUGGESTED_FILENAME_UTF16_UNITS) return cleaned;
  let out = "";
  let units = 0;
  for (const ch of cleaned) {
    if (units + ch.length > MAX_SUGGESTED_FILENAME_UTF16_UNITS) break;
    out += ch;
    units += ch.length;
  }
  const trimmed = out.trim();
  return trimmed && trimmed !== "." && trimmed !== ".." ? trimmed : "";
}

type TestDialogEntry = {
  kind: "confirmUnsafeLocation" | "startupUnsafeWarning";
  detail: string;
};

function testDialogLog(): TestDialogEntry[] {
  const g = globalThis as { __spherseTestDialogs?: TestDialogEntry[] };
  g.__spherseTestDialogs ??= [];
  return g.__spherseTestDialogs;
}

function forcedDialogSeam(): { record: (entry: TestDialogEntry) => void; response: number } | null {
  const raw = process.env.SPHERSE_E2E_DIALOG_RESPONSE;
  if (raw === undefined) return null;
  const response = Number.parseInt(raw, 10);
  return {
    record: (entry) => {
      testDialogLog().push(entry);
    },
    response: Number.isNaN(response) ? 0 : response,
  };
}

export async function confirmUnsafeLocation(
  targetPath: string,
  win: BrowserWindow | null,
): Promise<boolean> {
  if (!isInsideUnsafeZone(targetPath)) return true;
  const locale = normalizeLocale(getLocale());
  const options = {
    type: "warning" as const,
    title: translate(locale, "project.unsafeLocation.title"),
    message: translate(locale, "project.unsafeLocation.title"),
    detail: translate(locale, "project.unsafeLocation.message"),
    buttons: [
      translate(locale, "project.unsafeLocation.openAnyway"),
      translate(locale, "common.cancel"),
    ],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
  const forced = forcedDialogSeam();
  if (forced) {
    forced.record({ kind: "confirmUnsafeLocation", detail: options.detail });
    return forced.response === 0;
  }
  const result = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options);
  return result.response === 0;
}

export function registerProjectIpc(
  getWindow: () => BrowserWindow | null,
): void {
  let unsafeStartupWarningShown = false;

  async function warnUnsafeRestoredProjects(
    restored: Array<{ name: string; path: string }>,
  ): Promise<void> {
    if (unsafeStartupWarningShown) return;
    const unsafeNames = restored
      .filter((r) => isInsideUnsafeZone(r.path))
      .map((r) => r.name);
    if (unsafeNames.length === 0) return;
    unsafeStartupWarningShown = true;
    const locale = normalizeLocale(getLocale());
    const options = {
      type: "warning" as const,
      title: translate(locale, "project.unsafeLocation.title"),
      message: translate(locale, "project.unsafeLocation.title"),
      detail: translate(locale, "project.unsafeLocation.startupMessage", {
        names: unsafeNames.join(
          translate(locale, "project.unsafeLocation.namesSeparator"),
        ),
      }),
      buttons: [translate(locale, "project.unsafeLocation.acknowledge")],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    const forced = forcedDialogSeam();
    if (forced) {
      forced.record({ kind: "startupUnsafeWarning", detail: options.detail });
      return;
    }
    try {
      const win = getWindow();
      if (win) await dialog.showMessageBox(win, options);
      else await dialog.showMessageBox(options);
    } catch (err) {
      unsafeStartupWarningShown = false;
      console.error("[restore-projects] failed to show unsafe location warning:", err);
    }
  }

  handleMainFrameIpc("select-directory", getWindow, async () => {
    const forcedDir = process.env.SPHERSE_E2E_SELECT_DIRECTORY;
    if (forcedDir) return forcedDir;
    const win = getWindow();
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  handleMainFrameIpc("open-project", getWindow, async (_event, projectRoot: string) => {
    if (!(await confirmUnsafeLocation(projectRoot, getWindow()))) return null;
    return registerProject(projectRoot, { lastOpened: new Date().toISOString() });
  });

  handleMainFrameIpc("get-server-port", getWindow, () => {
    return getServerPort();
  });

  handleMainFrameIpc("add-open-project", getWindow, async (_event, projectId: string, projectPath: string, name?: unknown) => {
    const resolvedName =
      typeof name === "string" && name.trim().length > 0
        ? name.trim()
        : getRegisteredProjectName(projectId);
    addOpenProject(projectId, projectPath, resolvedName);
  });

  handleMainFrameIpc("restore-projects", getWindow, async () => {
    const entries = getOpenProjects().slice().sort((a, b) => (b.lastOpened ?? "").localeCompare(a.lastOpened ?? ""));
    const results: Array<{ id: string; path: string; name: string; lastOpened: string }> = [];
    for (const entry of entries) {
      try {
        const registered = await registerProject(entry.path, { lastOpened: entry.lastOpened });
        const resolvedName = registered.name ?? entry.name;
        if (resolvedName !== entry.name || registered.projectId !== entry.id) {
          updateOpenProjectName(registered.projectId, resolvedName, entry.path);
        }
        results.push({ id: registered.projectId, path: entry.path, name: resolvedName, lastOpened: entry.lastOpened });
      } catch (err) {
        console.error(`[restore-projects] failed to open project at ${entry.path}:`, err);
      }
    }
    await warnUnsafeRestoredProjects(results);
    return results;
  });

  handleMainFrameIpc("close-project", getWindow, async (_event, projectId: string, projectPath: string) => {
    await unregisterProject(projectId);
    removeOpenProject(projectPath);
    if (getLastActiveProject() === projectId) {
      setLastActiveProject(null);
    }
  });

  handleMainFrameIpc("open-project-folder", getWindow, async (_event, projectPath: string) => {
    if (typeof projectPath !== "string" || projectPath.length === 0) return;
    const normalizeForCompare = (p: string) => {
      const resolved = path.resolve(p);
      return process.platform === "win32" ? resolved.toLowerCase() : resolved;
    };
    const targetNorm = normalizeForCompare(projectPath);
    const matched = getOpenProjects().find((entry) => normalizeForCompare(entry.path) === targetNorm);
    if (!matched) {
      throw new Error("Project folder is not an open project");
    }
    const error = await shell.openPath(path.resolve(matched.path));
    if (error) throw new Error(error);
  });

  handleMainFrameIpc("open-file", getWindow, async (_event, filePath: string) => {
    if (typeof filePath !== "string" || filePath.length === 0) return;
    const projectRoots = getOpenProjects().map((entry) => entry.path);
    if (!isInsideAnyOpenProject(filePath, projectRoots)) return;
    const error = await shell.openPath(path.resolve(filePath));
    if (error) throw new Error(error);
  });

  handleMainFrameIpc(
    "download-file",
    getWindow,
    async (_event, filePath: string, suggestedFilename?: string) => {
      if (typeof filePath !== "string" || filePath.length === 0) return;
      const source = path.resolve(filePath);
      const projectRoots = getOpenProjects().map((entry) => entry.path);
      if (!isInsideAnyOpenProject(source, projectRoots)) {
        throw new Error("File is not inside an open project");
      }
      const forcedTarget = process.env.SPHERSE_E2E_SAVE_DIALOG_PATH;
      let target: string | null = forcedTarget ?? null;
      if (!forcedTarget) {
        const win = getWindow();
        if (!win) return;
        const safeSuggested = sanitizeSuggestedFilename(suggestedFilename);
        const defaultPath = safeSuggested || path.basename(source);
        const result = await dialog.showSaveDialog(win, { defaultPath });
        target = result.canceled ? null : result.filePath ?? null;
      }
      if (!target) return;
      await fs.copyFile(source, target);
    },
  );

  handleMainFrameIpc("open-external", getWindow, async (_event, url: string) => {
    if (typeof url !== "string") return;
    const parsed = (() => {
      try {
        return new URL(url);
      } catch {
        return null;
      }
    })();
    if (
      parsed &&
      (parsed.protocol === "http:" ||
        parsed.protocol === "https:" ||
        parsed.protocol === "mailto:" ||
        parsed.protocol === "tel:")
    ) {
      await shell.openExternal(url);
    }
  });

  handleMainFrameIpc("set-last-active-project", getWindow, (_event, projectId: string) => {
    setLastActiveProject(projectId);
    const ts = bumpLastOpenedById(projectId);
    if (ts) setProjectLastOpened(projectId, ts);
  });

  handleMainFrameIpc("get-last-active-project", getWindow, () => {
    return getLastActiveProject();
  });

  handleMainFrameIpc("show-save-dialog", getWindow, async (_event, options: { defaultPath?: string; filters?: Array<{ name: string; extensions: string[] }> }) => {
    const win = getWindow();
    if (!win) return null;
    const result = await dialog.showSaveDialog(win, {
      defaultPath: options.defaultPath,
      ...(options.filters ? { filters: options.filters } : {}),
    });
    return result.canceled ? null : result.filePath;
  });
}
