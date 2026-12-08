import type { BrowserWindow } from "electron";
import type { DesktopPrefs, GeneralPrefs } from "@spherse/app/host-bridge";
import { getGeneralPrefs, saveGeneralPrefs, getDesktopPrefs, saveDesktopPrefs } from "../settings.js";
import { syncTray } from "../tray.js";
import { handleMainFrameIpc } from "./guard.js";

export function registerHostPrefsIpc(getWindow: () => BrowserWindow | null): void {
  handleMainFrameIpc("get-general-prefs", getWindow, () => {
    return getGeneralPrefs();
  });

  handleMainFrameIpc("save-general-prefs", getWindow, (_event, prefs: GeneralPrefs) => {
    saveGeneralPrefs(prefs);
    syncTray();
    return { success: true };
  });

  handleMainFrameIpc("get-desktop-prefs", getWindow, () => {
    return getDesktopPrefs();
  });

  handleMainFrameIpc("save-desktop-prefs", getWindow, (_event, prefs: DesktopPrefs) => {
    saveDesktopPrefs(prefs);
    syncTray();
    return { success: true };
  });
}
