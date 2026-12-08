import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";

export function assertMainFrameSender(
  event: IpcMainInvokeEvent | undefined,
  getWindow: () => BrowserWindow | null,
): void {
  const win = getWindow();
  if (!win || win.isDestroyed()) {
    throw new Error("IPC rejected: main window unavailable");
  }
  const contents = win.webContents;
  if (!event || event.sender !== contents || event.senderFrame !== contents.mainFrame) {
    throw new Error("IPC rejected: non-main frame");
  }
}

export function handleMainFrameIpc<Args extends unknown[], Result>(
  channel: string,
  getWindow: () => BrowserWindow | null,
  handler: (event: IpcMainInvokeEvent, ...args: Args) => Result | Promise<Result>,
): void {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    assertMainFrameSender(event, getWindow);
    return handler(event, ...(args as Args));
  });
}
