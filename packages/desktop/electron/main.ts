import { app } from "electron";
import { createWindow, getMainWindow } from "./window.js";
import { getMobileAccess } from "./settings.js";
import { migrateLegacySettings } from "./migrate-legacy-settings.js";
import { fixPath } from "./fix-path.js";
import { ensureServer, getServerPort } from "./server.js";
import { registerAllIpc } from "./ipc/index.js";
import { startAutoUpdateChecks, updater } from "./updater.js";
import { setupContextMenu } from "./ipc/context-menu.js";
import { getTunnelManager } from "./tunnel/manager.js";
import { registerQuitHandlers } from "./quit-handlers.js";
import { attachCloseToTray, destroyTray, showMainWindow, syncTray } from "./tray.js";

let stopAutoUpdateChecks: (() => void) | null = null;

app.whenReady().then(async () => {
  await fixPath();
  await migrateLegacySettings();
  await ensureServer();
  const mainWindow = createWindow();
  setupContextMenu(mainWindow);
  attachCloseToTray(mainWindow);
  registerAllIpc(getMainWindow);
  syncTray();
  stopAutoUpdateChecks = startAutoUpdateChecks();

  const mobile = getMobileAccess();
  if (mobile.enabled && (mobile.mode ?? "quick") === "quick") {
    try {
      void getTunnelManager().start(getServerPort());
    } catch (err) {
      console.error("[main] failed to start tunnel on launch:", err);
    }
  }
});

registerQuitHandlers();

app.on("will-quit", () => {
  stopAutoUpdateChecks?.();
  stopAutoUpdateChecks = null;
  updater.dispose();
  destroyTray();
});

app.on("activate", () => {
  void showMainWindow();
});

app.on("second-instance", () => {
  void showMainWindow();
});
