import { describe, expect, it, vi } from "vitest";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { EventEmitter } from "node:events";
import type { FsWatchEvent } from "../fs-port.js";
import { NodeFsPort } from "../node/node-fs-port.js";
import { runFsPortContract } from "./fs-port-contracts.js";

describe("NodeFsPort", () => {
  runFsPortContract("NodeFsPort", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "fs-port-contract-"));
    return {
      port: new NodeFsPort(tmpDir),
      close: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
    };
  });

  it("closes handle before removing orphan file when writeFileIfMissing fails during write", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "node-fs-port-wifm-write-"));
    const port = new NodeFsPort(tmpDir);
    const realOpen = fsPromises.open.bind(fsPromises);
    const realRm = fsPromises.rm.bind(fsPromises);
    const writeError = Object.assign(new Error("no space left"), { code: "ENOSPC" });
    const order: string[] = [];
    let closeCalls = 0;
    const openSpy = vi.spyOn(fsPromises, "open").mockImplementation(async (target, flags) => {
      const realHandle = await realOpen(target, flags);
      const originalClose = realHandle.close.bind(realHandle);
      vi.spyOn(realHandle, "writeFile").mockRejectedValue(writeError);
      vi.spyOn(realHandle, "close").mockImplementation(async () => {
        closeCalls += 1;
        order.push("close");
        await originalClose();
      });
      return realHandle;
    });
    const rmSpy = vi.spyOn(fsPromises, "rm").mockImplementation(async (target, options) => {
      order.push("rm");
      return realRm(target, options);
    });
    try {
      await expect(port.writeFileIfMissing("chunk.jsonl", "payload")).rejects.toBe(writeError);
      expect(closeCalls).toBe(1);
      expect(order).toEqual(["close", "rm"]);
      expect(fs.existsSync(path.join(tmpDir, "chunk.jsonl"))).toBe(false);
    } finally {
      rmSpy.mockRestore();
      openSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("preserves primary writeFile error when close also fails in writeFileIfMissing", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "node-fs-port-wifm-both-"));
    const port = new NodeFsPort(tmpDir);
    const realOpen = fsPromises.open.bind(fsPromises);
    const realRm = fsPromises.rm.bind(fsPromises);
    const writeError = Object.assign(new Error("disk full"), { code: "ENOSPC" });
    const closeError = Object.assign(new Error("close io error"), { code: "EIO" });
    const order: string[] = [];
    let closeCalls = 0;
    const openSpy = vi.spyOn(fsPromises, "open").mockImplementation(async (target, flags) => {
      const realHandle = await realOpen(target, flags);
      const originalClose = realHandle.close.bind(realHandle);
      vi.spyOn(realHandle, "writeFile").mockRejectedValue(writeError);
      vi.spyOn(realHandle, "close").mockImplementation(async () => {
        closeCalls += 1;
        order.push("close");
        await originalClose();
        throw closeError;
      });
      return realHandle;
    });
    const rmSpy = vi.spyOn(fsPromises, "rm").mockImplementation(async (target, options) => {
      order.push("rm");
      return realRm(target, options);
    });
    try {
      await expect(port.writeFileIfMissing("chunk.jsonl", "payload")).rejects.toBe(writeError);
      expect(closeCalls).toBe(1);
      expect(order).toEqual(["close", "rm"]);
      expect(fs.existsSync(path.join(tmpDir, "chunk.jsonl"))).toBe(false);
    } finally {
      rmSpy.mockRestore();
      openSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("propagates close error and cleans up file after close when write succeeds but close fails", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "node-fs-port-wifm-close-"));
    const port = new NodeFsPort(tmpDir);
    const realOpen = fsPromises.open.bind(fsPromises);
    const realRm = fsPromises.rm.bind(fsPromises);
    const closeError = Object.assign(new Error("flush failed"), { code: "EIO" });
    const order: string[] = [];
    let closeCalls = 0;
    const openSpy = vi.spyOn(fsPromises, "open").mockImplementation(async (target, flags) => {
      const realHandle = await realOpen(target, flags);
      const originalClose = realHandle.close.bind(realHandle);
      vi.spyOn(realHandle, "close").mockImplementation(async () => {
        closeCalls += 1;
        order.push("close");
        await originalClose();
        throw closeError;
      });
      return realHandle;
    });
    const rmSpy = vi.spyOn(fsPromises, "rm").mockImplementation(async (target, options) => {
      order.push("rm");
      return realRm(target, options);
    });
    try {
      await expect(port.writeFileIfMissing("chunk.jsonl", "payload")).rejects.toBe(closeError);
      expect(closeCalls).toBe(1);
      expect(order).toEqual(["close", "rm"]);
      expect(fs.existsSync(path.join(tmpDir, "chunk.jsonl"))).toBe(false);
    } finally {
      rmSpy.mockRestore();
      openSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("handles FSWatcher error events without crashing and closes cleanly", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "node-fs-port-err-"));
    const fakeWatcher = Object.assign(new EventEmitter(), { close: vi.fn() });
    const spy = vi.spyOn(fs, "watch").mockReturnValue(fakeWatcher as unknown as fs.FSWatcher);
    try {
      const port = new NodeFsPort(tmpDir);
      const stop = port.watch("", () => {});
      expect(() => fakeWatcher.emit("error", new Error("EPERM"))).not.toThrow();
      expect(fakeWatcher.close).toHaveBeenCalledTimes(1);
      expect(() => stop()).not.toThrow();
      expect(fakeWatcher.close).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("ignores in-flight stat callbacks that resolve after watch is closed", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "node-fs-port-inflight-"));
    fs.writeFileSync(path.join(tmpDir, "a.txt"), "v1");
    let listener: fs.WatchListener<string> | undefined;
    const fakeWatcher = Object.assign(new EventEmitter(), { close: vi.fn() });
    const watchSpy = vi.spyOn(fs, "watch").mockImplementation(((_p: unknown, _o: unknown, cb: unknown) => {
      listener = cb as fs.WatchListener<string>;
      return fakeWatcher as unknown as fs.FSWatcher;
    }) as typeof fs.watch);
    let releaseStat!: () => void;
    const statGate = new Promise<void>((resolve) => {
      releaseStat = resolve;
    });
    const realStat = fsPromises.stat.bind(fsPromises);
    const statSpy = vi.spyOn(fsPromises, "stat").mockImplementation(async (target, ...rest) => {
      await statGate;
      return realStat(target, ...(rest as []));
    });
    try {
      const port = new NodeFsPort(tmpDir);
      const events: FsWatchEvent[] = [];
      const stop = port.watch("", (event) => events.push(event));
      await new Promise((resolve) => setTimeout(resolve, 30));
      listener!("change", "a.txt");
      stop();
      releaseStat();
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(events).toEqual([]);
    } finally {
      releaseStat();
      statSpy.mockRestore();
      watchSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("clears descendant seen keys when a directory is unlinked so recreated files emit add", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "node-fs-port-dir-unlink-"));
    fs.mkdirSync(path.join(tmpDir, "dir"));
    fs.writeFileSync(path.join(tmpDir, "dir", "f.txt"), "v1");
    let listener: fs.WatchListener<string> | undefined;
    const fakeWatcher = Object.assign(new EventEmitter(), { close: vi.fn() });
    const watchSpy = vi.spyOn(fs, "watch").mockImplementation(((_p: unknown, _o: unknown, cb: unknown) => {
      listener = cb as fs.WatchListener<string>;
      return fakeWatcher as unknown as fs.FSWatcher;
    }) as typeof fs.watch);
    try {
      const port = new NodeFsPort(tmpDir);
      const events: FsWatchEvent[] = [];
      const stop = port.watch("", (event) => events.push(event));
      await new Promise((resolve) => setTimeout(resolve, 30));
      fs.rmSync(path.join(tmpDir, "dir"), { recursive: true, force: true });
      listener!("rename", "dir");
      await new Promise((resolve) => setTimeout(resolve, 30));
      fs.mkdirSync(path.join(tmpDir, "dir"));
      fs.writeFileSync(path.join(tmpDir, "dir", "f.txt"), "v2");
      listener!("rename", path.join("dir", "f.txt"));
      await new Promise((resolve) => setTimeout(resolve, 30));
      stop();
      expect(events).toEqual([
        { relPath: "dir", kind: "unlink" },
        { relPath: "dir/f.txt", kind: "add" },
      ]);
    } finally {
      watchSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("retries transient EPERM/EBUSY errors on win32 rename and fails fast on non-win32", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "node-fs-port-win-rename-"));
    const port = new NodeFsPort(tmpDir);
    await port.writeFile("src.tmp", "next");
    await port.writeFile("dst.json", "prev");
    const originalPlatform = process.platform;
    const realRename = fsPromises.rename.bind(fsPromises);
    let calls = 0;
    const renameSpy = vi.spyOn(fsPromises, "rename").mockImplementation(async (from, to) => {
      calls += 1;
      if (calls <= 2) {
        const err = new Error("busy") as NodeJS.ErrnoException;
        err.code = calls === 1 ? "EBUSY" : "EPERM";
        throw err;
      }
      return realRename(from, to);
    });
    try {
      Object.defineProperty(process, "platform", { value: "win32" });
      await port.rename("src.tmp", "dst.json");
      expect(calls).toBe(3);
      expect(await port.readFile("dst.json")).toBe("next");

      await port.writeFile("src2.tmp", "v2");
      calls = 0;
      Object.defineProperty(process, "platform", { value: "darwin" });
      await expect(port.rename("src2.tmp", "dst.json")).rejects.toThrow("busy");
      expect(calls).toBe(1);
    } finally {
      Object.defineProperty(process, "platform", { value: originalPlatform });
      renameSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("marks symbolic links with isSymbolicLink: true in readdir", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "node-fs-port-symlink-"));
    try {
      const port = new NodeFsPort(tmpDir);
      await port.writeFile("real.txt", "hello");
      fs.symlinkSync(path.join(tmpDir, "real.txt"), path.join(tmpDir, "link.txt"));
      const entries = await port.readdir("");
      expect(entries.find((e) => e.name === "real.txt")).toEqual({
        name: "real.txt",
        isDirectory: false,
      });
      expect(entries.find((e) => e.name === "link.txt")).toEqual({
        name: "link.txt",
        isDirectory: false,
        isSymbolicLink: true,
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
