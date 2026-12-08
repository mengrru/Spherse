import { describe, expect, it, vi } from "vitest";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";

const handlers = new Map<string, (...args: unknown[]) => unknown>();

vi.mock("electron", () => ({
  ipcMain: {
    handle: vi.fn((channel: string, fn: (...args: unknown[]) => unknown) => {
      handlers.set(channel, fn);
    }),
  },
}));

import { assertMainFrameSender, handleMainFrameIpc } from "./guard.js";

function createFakeWindow(destroyed = false) {
  const mainFrame = { frameTreeNodeId: 1 };
  const webContents = { mainFrame };
  const win = {
    isDestroyed: () => destroyed,
    webContents,
  } as unknown as BrowserWindow;
  return { win, webContents, mainFrame };
}

describe("Electron IPC main-frame guard", () => {
  it("allows calls from mainWindow.webContents.mainFrame", () => {
    const { win, webContents, mainFrame } = createFakeWindow();
    const event = { sender: webContents, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
    expect(() => assertMainFrameSender(event, () => win)).not.toThrow();

    handleMainFrameIpc("test:ok", () => win, (_ev, n: number) => n * 2);
    expect(handlers.get("test:ok")!(event, 21)).toBe(42);
  });

  it("rejects calls from subframes, foreign webContents, destroyed window, or missing window", () => {
    const { win, webContents, mainFrame } = createFakeWindow();
    const subframeEvent = {
      sender: webContents,
      senderFrame: { frameTreeNodeId: 2 },
    } as unknown as IpcMainInvokeEvent;
    const foreignEvent = {
      sender: { mainFrame },
      senderFrame: mainFrame,
    } as unknown as IpcMainInvokeEvent;

    expect(() => assertMainFrameSender(subframeEvent, () => win)).toThrow("non-main frame");
    expect(() => assertMainFrameSender(foreignEvent, () => win)).toThrow("non-main frame");
    expect(() => assertMainFrameSender(undefined, () => win)).toThrow("non-main frame");
    expect(() => assertMainFrameSender(subframeEvent, () => null)).toThrow("main window unavailable");

    const destroyed = createFakeWindow(true);
    const validForDestroyed = {
      sender: destroyed.webContents,
      senderFrame: destroyed.mainFrame,
    } as unknown as IpcMainInvokeEvent;
    expect(() => assertMainFrameSender(validForDestroyed, () => destroyed.win)).toThrow(
      "main window unavailable",
    );
  });
});
