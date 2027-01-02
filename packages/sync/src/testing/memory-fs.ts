import {
  ConflictError,
  type FsAppendOptions,
  type FsEntry,
  type FsPort,
  type FsPortCapabilities,
  type FsStat,
  type FsWatchEvent,
} from "@spherse/storage";
import type { PathMutex, SyncBaseline, SyncStateStore } from "../types.js";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8");

function missingError(relPath: string): Error & { code: string } {
  const err = new Error(`ENOENT: no such file or directory, ${relPath}`) as Error & {
    code: string;
  };
  err.code = "ENOENT";
  return err;
}

function cleanRel(rel: string): string {
  return rel.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
}

function parentOf(rel: string): string {
  const idx = rel.lastIndexOf("/");
  return idx === -1 ? "" : rel.slice(0, idx);
}

export interface MemoryFsPortOptions {
  atomicRename?: boolean;
  now?: () => number;
}

export class MemoryFsPort implements FsPort {
  readonly capabilities: FsPortCapabilities;
  private readonly now: () => number;
  private readonly files = new Map<string, { data: Uint8Array; mtime: number }>();
  private readonly dirs = new Set<string>([""]);
  private readonly symlinks = new Set<string>();
  private readonly watchers = new Set<(event: FsWatchEvent) => void>();
  private writeHook: ((relPath: string, data: Uint8Array) => Promise<void> | void) | null = null;

  constructor(options: MemoryFsPortOptions = {}) {
    this.capabilities = {
      atomicRename: options.atomicRename ?? true,
      watch: true,
    };
    this.now = options.now ?? (() => Date.now());
  }

  setWriteHook(hook: ((relPath: string, data: Uint8Array) => Promise<void> | void) | null): void {
    this.writeHook = hook;
  }

  addSymlink(relPath: string): void {
    const p = cleanRel(relPath);
    this.ensureParents(p);
    this.symlinks.add(p);
  }

  snapshotFiles(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of [...this.files.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      out[k] = textDecoder.decode(v.data);
    }
    return out;
  }

  private ensureParents(relPath: string): void {
    const parts = relPath.split("/").filter(Boolean);
    let cur = "";
    for (let i = 0; i < parts.length - 1; i += 1) {
      cur = cur ? `${cur}/${parts[i]}` : parts[i];
      this.dirs.add(cur);
    }
  }

  private emit(relPath: string, kind: FsWatchEvent["kind"]): void {
    for (const cb of [...this.watchers]) {
      cb({ relPath, kind });
    }
  }

  async readFile(relPath: string): Promise<string> {
    const bytes = await this.readBinaryFile(relPath);
    return textDecoder.decode(bytes);
  }

  async readBinaryFile(relPath: string): Promise<Uint8Array> {
    const p = cleanRel(relPath);
    const entry = this.files.get(p);
    if (!entry) throw missingError(p);
    const copy = new Uint8Array(entry.data.byteLength);
    copy.set(entry.data);
    return copy;
  }

  async writeFile(relPath: string, content: string): Promise<void> {
    await this.writeBinaryFile(relPath, textEncoder.encode(content));
  }

  async writeBinaryFile(relPath: string, data: Uint8Array): Promise<void> {
    const p = cleanRel(relPath);
    if (this.dirs.has(p)) {
      const err = new Error(`EISDIR: illegal operation on a directory, ${p}`) as Error & {
        code: string;
      };
      err.code = "EISDIR";
      throw err;
    }
    if (this.writeHook) {
      await this.writeHook(p, data);
    }
    this.ensureParents(p);
    const existed = this.files.has(p);
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    this.files.set(p, { data: copy, mtime: this.now() });
    this.emit(p, existed ? "change" : "add");
  }

  async writeFileIfMissing(relPath: string, content: string): Promise<boolean> {
    const p = cleanRel(relPath);
    if (this.files.has(p)) return false;
    await this.writeFile(p, content);
    return true;
  }

  async appendFile(relPath: string, content: string, options?: FsAppendOptions): Promise<void> {
    const p = cleanRel(relPath);
    const existing = this.files.get(p);
    const actualSize = existing?.data.byteLength ?? 0;
    if (options?.expectedSize !== undefined && actualSize !== options.expectedSize) {
      throw new ConflictError(`Expected size ${options.expectedSize}, got ${actualSize}`);
    }
    const extra = textEncoder.encode(content);
    const merged = new Uint8Array(actualSize + extra.byteLength);
    if (existing) merged.set(existing.data, 0);
    merged.set(extra, actualSize);
    await this.writeBinaryFile(p, merged);
  }

  async mkdirp(relPath: string): Promise<void> {
    const p = cleanRel(relPath);
    if (!p) return;
    const parts = p.split("/").filter(Boolean);
    let cur = "";
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      if (this.files.has(cur)) {
        throw new Error(`EEXIST: file already exists at directory path ${cur}`);
      }
      if (!this.dirs.has(cur)) {
        this.dirs.add(cur);
        this.emit(cur, "add");
      }
    }
  }

  async readdir(relPath: string): Promise<FsEntry[]> {
    const dir = cleanRel(relPath);
    if (dir !== "" && !this.dirs.has(dir)) {
      throw missingError(dir);
    }
    const children = new Map<string, FsEntry>();
    const prefix = dir ? `${dir}/` : "";

    for (const d of this.dirs) {
      if (!d || d === dir) continue;
      if (prefix && !d.startsWith(prefix)) continue;
      const rest = prefix ? d.slice(prefix.length) : d;
      if (!rest.includes("/")) {
        children.set(rest, { name: rest, isDirectory: true, isSymbolicLink: false });
      }
    }
    for (const f of this.files.keys()) {
      if (prefix && !f.startsWith(prefix)) continue;
      const rest = prefix ? f.slice(prefix.length) : f;
      if (!rest.includes("/")) {
        children.set(rest, { name: rest, isDirectory: false, isSymbolicLink: false });
      }
    }
    for (const s of this.symlinks) {
      if (prefix && !s.startsWith(prefix)) continue;
      const rest = prefix ? s.slice(prefix.length) : s;
      if (!rest.includes("/")) {
        children.set(rest, { name: rest, isDirectory: false, isSymbolicLink: true });
      }
    }
    return [...children.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async stat(relPath: string): Promise<FsStat | null> {
    const p = cleanRel(relPath);
    if (p === "" || this.dirs.has(p)) {
      return { isFile: false, isDirectory: true, size: 0, mtime: 0 };
    }
    const f = this.files.get(p);
    if (f) {
      return { isFile: true, isDirectory: false, size: f.data.byteLength, mtime: f.mtime };
    }
    return null;
  }

  async unlink(relPath: string): Promise<void> {
    const p = cleanRel(relPath);
    if (this.files.delete(p)) {
      this.emit(p, "unlink");
    }
  }

  async rm(relPath: string, options: { recursive: boolean }): Promise<void> {
    const p = cleanRel(relPath);
    if (this.files.delete(p)) {
      this.emit(p, "unlink");
      return;
    }
    if (options.recursive && this.dirs.has(p)) {
      const prefix = `${p}/`;
      for (const f of [...this.files.keys()]) {
        if (f.startsWith(prefix)) {
          this.files.delete(f);
          this.emit(f, "unlink");
        }
      }
      for (const d of [...this.dirs]) {
        if (d === p || d.startsWith(prefix)) {
          this.dirs.delete(d);
        }
      }
      this.emit(p, "unlink");
    }
  }

  async rename(from: string, to: string): Promise<void> {
    const src = cleanRel(from);
    const dst = cleanRel(to);
    const f = this.files.get(src);
    if (!f) throw missingError(src);
    this.ensureParents(dst);
    const existed = this.files.has(dst);
    this.files.delete(src);
    this.files.set(dst, { data: f.data, mtime: this.now() });
    this.emit(src, "unlink");
    this.emit(dst, existed ? "change" : "add");
  }

  async copyFile(from: string, to: string): Promise<void> {
    const bytes = await this.readBinaryFile(from);
    await this.writeBinaryFile(to, bytes);
  }

  async copyTree(from: string, to: string): Promise<void> {
    const src = cleanRel(from);
    const dst = cleanRel(to);
    if (this.files.has(src)) {
      await this.copyFile(src, dst);
      return;
    }
    const prefix = src ? `${src}/` : "";
    for (const [k, v] of [...this.files.entries()]) {
      if (prefix && !k.startsWith(prefix)) continue;
      const tail = prefix ? k.slice(prefix.length) : k;
      const target = dst ? `${dst}/${tail}` : tail;
      await this.writeBinaryFile(target, v.data);
    }
  }

  watch(_relPath: string, onChange: (event: FsWatchEvent) => void): () => void {
    this.watchers.add(onChange);
    return () => {
      this.watchers.delete(onChange);
    };
  }

  setFileMtime(relPath: string, mtime: number): void {
    const entry = this.files.get(cleanRel(relPath));
    if (entry) entry.mtime = mtime;
  }

  pruneEmptyParentDir(relPath: string): void {
    const dir = parentOf(cleanRel(relPath));
    if (dir && this.dirs.has(dir)) {
      const prefix = `${dir}/`;
      const hasAny = [...this.files.keys()].some((k) => k.startsWith(prefix));
      if (!hasAny) this.dirs.delete(dir);
    }
  }
}

export class MemorySyncStateStore implements SyncStateStore {
  private snapshot: SyncBaseline | null = null;

  async load(): Promise<SyncBaseline | null> {
    return this.snapshot ? structuredClone(this.snapshot) : null;
  }

  async save(baseline: SyncBaseline): Promise<void> {
    this.snapshot = structuredClone(baseline);
  }

  async clear(): Promise<void> {
    this.snapshot = null;
  }

  peek(): SyncBaseline | null {
    return this.snapshot ? structuredClone(this.snapshot) : null;
  }
}

export class SimplePathMutex implements PathMutex {
  private readonly chains = new Map<string, Promise<void>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const next = prev.then(() => gate);
    this.chains.set(key, next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.chains.get(key) === next) {
        this.chains.delete(key);
      }
    }
  }
}
