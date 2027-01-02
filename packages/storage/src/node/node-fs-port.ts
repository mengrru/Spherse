import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { ConflictError } from "../errors.js";
import { isMissingFileError, type FsAppendOptions, type FsEntry, type FsPort, type FsStat, type FsWatchEvent } from "../fs-port.js";

const WIN_RENAME_RETRY_DELAYS_MS = [20, 50, 100, 200] as const;

function isWinTransientRenameError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === "EPERM" || code === "EBUSY";
}

function toPosix(rel: string): string {
  return rel.split(path.sep).join("/");
}

function assertRelInside(rel: string): string {
  if (path.isAbsolute(rel)) throw new Error(`FsPort rejects absolute path: ${rel}`);
  const normalized = path.normalize(rel);
  if (normalized === ".." || normalized.startsWith(`..${path.sep}`)) {
    throw new Error(`FsPort rejects escaping path: ${rel}`);
  }
  return normalized;
}

export class NodeFsPort implements FsPort {
  readonly capabilities = { atomicRename: true, watch: true };
  private readonly root: string;

  constructor(projectRoot: string) {
    this.root = path.resolve(projectRoot);
  }

  private abs(rel: string): string {
    return path.join(this.root, assertRelInside(rel));
  }

  async readFile(rel: string): Promise<string> {
    return fs.readFile(this.abs(rel), "utf-8");
  }

  async readBinaryFile(rel: string): Promise<Uint8Array> {
    const buffer = await fs.readFile(this.abs(rel));
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }

  async writeFile(rel: string, content: string): Promise<void> {
    await fs.writeFile(this.abs(rel), content, "utf-8");
  }

  async writeBinaryFile(rel: string, data: Uint8Array): Promise<void> {
    await fs.writeFile(this.abs(rel), data);
  }

  async writeFileIfMissing(rel: string, content: string): Promise<boolean> {
    const absPath = this.abs(rel);
    let handle: fs.FileHandle;
    try {
      handle = await fs.open(absPath, "wx");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw err;
    }
    let writeErr: unknown;
    let hasWriteErr = false;
    try {
      await handle.writeFile(content, "utf-8");
    } catch (err) {
      writeErr = err;
      hasWriteErr = true;
    }
    let closeErr: unknown;
    let hasCloseErr = false;
    try {
      await handle.close();
    } catch (err) {
      closeErr = err;
      hasCloseErr = true;
    }
    if (hasWriteErr || hasCloseErr) {
      await fs.rm(absPath, { force: true }).catch(() => undefined);
      throw hasWriteErr ? writeErr : closeErr;
    }
    return true;
  }

  async appendFile(rel: string, content: string, options?: FsAppendOptions): Promise<void> {
    const absPath = this.abs(rel);
    if (options?.expectedSize !== undefined) {
      const st = await this.stat(rel);
      const actualSize = st?.size ?? 0;
      if (actualSize !== options.expectedSize) {
        throw new ConflictError(
          `Concurrent append conflict on ${rel}: expected size ${options.expectedSize}, got ${actualSize}`,
        );
      }
    }
    await fs.appendFile(absPath, content, "utf-8");
  }

  async mkdirp(rel: string): Promise<void> {
    await fs.mkdir(this.abs(rel), { recursive: true });
  }

  async readdir(rel: string): Promise<FsEntry[]> {
    const dirents = await fs.readdir(this.abs(rel), { withFileTypes: true });
    return dirents.map((dirent) => ({
      name: dirent.name,
      isDirectory: dirent.isDirectory(),
      ...(dirent.isSymbolicLink() ? { isSymbolicLink: true } : {}),
    }));
  }

  async stat(rel: string): Promise<FsStat | null> {
    try {
      const s = await fs.stat(this.abs(rel));
      return {
        isFile: s.isFile(),
        isDirectory: s.isDirectory(),
        size: s.size,
        mtime: s.mtimeMs,
        id: `${s.dev}:${s.ino}`,
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  async unlink(rel: string): Promise<void> {
    await fs.rm(this.abs(rel), { force: true });
  }

  async rm(rel: string, options: { recursive: boolean }): Promise<void> {
    await fs.rm(this.abs(rel), { force: true, recursive: options.recursive });
  }

  async rename(from: string, to: string): Promise<void> {
    const fromAbs = this.abs(from);
    const toAbs = this.abs(to);
    if (process.platform !== "win32") {
      await fs.rename(fromAbs, toAbs);
      return;
    }
    for (let attempt = 0; ; attempt += 1) {
      try {
        await fs.rename(fromAbs, toAbs);
        return;
      } catch (err) {
        if (!isWinTransientRenameError(err) || attempt >= WIN_RENAME_RETRY_DELAYS_MS.length) {
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, WIN_RENAME_RETRY_DELAYS_MS[attempt]));
      }
    }
  }

  async copyFile(from: string, to: string): Promise<void> {
    await fs.copyFile(this.abs(from), this.abs(to));
  }

  async copyTree(from: string, to: string): Promise<void> {
    await fs.cp(this.abs(from), this.abs(to), { recursive: true, force: true });
  }

  watch(rel: string, onChange: (event: FsWatchEvent) => void): () => void {
    const absRoot = this.abs(rel);
    const seen = new Map<string, "file" | "dir" | null>();
    let ready = false;
    let closed = false;
    const rawPrefix = toPosix(path.relative(this.root, absRoot));
    const rootPrefix = rawPrefix === "." ? "" : rawPrefix;
    const invoke = (event: FsWatchEvent): void => {
      try {
        onChange(event);
      } catch {
        return;
      }
    };
    const scan = async (dir: string, prefix: string): Promise<void> => {
      if (closed) return;
      const dirents = await fs.readdir(dir, { withFileTypes: true });
      for (const dirent of dirents) {
        if (closed) return;
        const relPath = prefix === "" ? dirent.name : `${prefix}/${dirent.name}`;
        seen.set(relPath, dirent.isDirectory() ? "dir" : "file");
        if (dirent.isDirectory()) {
          await scan(path.join(dir, dirent.name), relPath);
        }
      }
    };
    const watcher = fsSync.watch(absRoot, { recursive: true }, (_eventType, filename) => {
      if (!ready || closed || !filename) return;
      const abs = path.join(absRoot, String(filename));
      const relPath = toPosix(path.relative(this.root, abs));
      if (relPath === "" || relPath === ".." || relPath.startsWith("../") || path.isAbsolute(relPath)) {
        return;
      }
      void (async () => {
        let s: fsSync.Stats;
        try {
          s = await fs.stat(abs);
        } catch (err) {
          if (closed || !isMissingFileError(err)) return;
          const previous = seen.get(relPath);
          seen.set(relPath, null);
          if (previous === "dir") {
            const childPrefix = `${relPath}/`;
            for (const key of [...seen.keys()]) {
              if (key.startsWith(childPrefix)) seen.delete(key);
            }
          }
          if (previous !== null && previous !== undefined) {
            invoke({ relPath, kind: "unlink" });
          }
          return;
        }
        if (closed) return;
        const previous = seen.get(relPath);
        const current = s.isFile() ? "file" : "dir";
        const kind: FsWatchEvent["kind"] = previous === null || previous === undefined ? "add" : "change";
        seen.set(relPath, current);
        invoke({ relPath, kind });
      })();
    });
    const stop = (): void => {
      if (closed) return;
      closed = true;
      try {
        watcher.close();
      } catch {
        return;
      }
    };
    watcher.on("error", stop);
    void scan(absRoot, rootPrefix)
      .catch(() => undefined)
      .then(() => {
        ready = true;
      });
    return stop;
  }
}
