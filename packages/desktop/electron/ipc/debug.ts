import { app } from "electron";
import type { BrowserWindow } from "electron";
import fs from "node:fs";
import { settingsStore, getModelSettingsPath } from "../settings.js";
import { handleMainFrameIpc } from "./guard.js";

export function registerDebugIpc(getWindow: () => BrowserWindow | null): void {
  handleMainFrameIpc("is-dev", getWindow, () => {
    return !app.isPackaged;
  });

  handleMainFrameIpc("toggle-dev-tools", getWindow, () => {
    const win = getWindow();
    if (!win) return;
    if (win.webContents.isDevToolsOpened()) {
      win.webContents.closeDevTools();
    } else {
      win.webContents.openDevTools();
    }
  });

  handleMainFrameIpc("is-dev-tools-open", getWindow, () => {
    const win = getWindow();
    return win?.webContents.isDevToolsOpened() ?? false;
  });

  handleMainFrameIpc("get-electron-store-data", getWindow, () => {
    return settingsStore.store;
  });

  handleMainFrameIpc("reload-renderer", getWindow, () => {
    const win = getWindow();
    win?.webContents.reload();
  });

  handleMainFrameIpc("reset-app-data", getWindow, () => {
    settingsStore.clear();
    fs.rmSync(getModelSettingsPath(), { force: true });
    app.relaunch();
    app.exit(0);
  });
}
