import { dialog } from "electron";
import type { BrowserWindow } from "electron";
import { handleMainFrameIpc } from "./guard.js";

export function registerSkillIpc(
  getWindow: () => BrowserWindow | null,
): void {
  handleMainFrameIpc("select-skill-zip", getWindow, async () => {
    const win = getWindow();
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      properties: ["openFile"],
      filters: [{ name: "Zip", extensions: ["zip"] }],
    });
    return result.canceled ? null : result.filePaths[0];
  });
}
