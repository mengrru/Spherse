import { app } from "electron";
import type { BrowserWindow } from "electron";
import { updater } from "../updater.js";
import { handleMainFrameIpc } from "./guard.js";

export function registerUpdaterIpc(
  getWindow: () => BrowserWindow | null,
): void {
  handleMainFrameIpc("check-for-updates", getWindow, (_event, opts: { silent: boolean }) => {
    return updater.checkForUpdates(opts);
  });
  handleMainFrameIpc("download-update", getWindow, () => updater.downloadUpdate());
  handleMainFrameIpc("install-update", getWindow, () => updater.installUpdate());
  handleMainFrameIpc("cancel-update", getWindow, () => updater.cancelUpdate());
  handleMainFrameIpc("get-update-state", getWindow, () => updater.getState());
  handleMainFrameIpc("get-app-version", getWindow, () => app.getVersion());
}
