import { BrowserWindow, shell } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);

let mainWindow: BrowserWindow | null = null;

export function isAllowedExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

export function isAllowedWindowNavigation(
  rawUrl: string,
  rendererUrl: string | undefined,
  rendererHtmlPath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    return false;
  }
  if (rendererUrl) {
    try {
      const expected = new URL(rendererUrl);
      return target.origin === expected.origin;
    } catch {
      return false;
    }
  }
  if (target.protocol !== "file:") return false;
  try {
    const pathImpl = platform === "win32" ? path.win32 : path.posix;
    const targetPath = pathImpl.resolve(fileURLToPath(target, { windows: platform === "win32" }));
    const expectedPath = pathImpl.resolve(rendererHtmlPath);
    if (platform === "win32") {
      return targetPath.toLowerCase() === expectedPath.toLowerCase();
    }
    return targetPath === expectedPath;
  } catch {
    return false;
  }
}

export function createWindow(): BrowserWindow {
  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  const rendererHtmlPath = path.join(__dirname, "../../renderer/index.html");

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    autoHideMenuBar: true,
    icon: path.join(__dirname, "../../build/spherse-icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "../../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedWindowNavigation(url, rendererUrl, rendererHtmlPath)) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.on("will-attach-webview", (event) => {
    event.preventDefault();
  });

  if (rendererUrl) {
    mainWindow.loadURL(rendererUrl);
  } else {
    mainWindow.loadFile(rendererHtmlPath);
  }

  return mainWindow;
}

export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}
