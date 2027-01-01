import { uuid } from "../../utils/random.js";
import type { FileWriteMutex } from "../../utils/file-write-mutex.js";
import type { Logger } from "../../logger.js";
import { isMissingFileError, type FsPort } from "../../store/fs-port.js";
import { sha256Hex } from "../../utils/sha256.js";
import { dirname } from "../../utils/paths.js";
import { OutlineCache } from "./outline-cache.js";
import { buildOutline } from "./outline.js";
import { checkManifestHealth, readManifestFromDoc } from "./manifest.js";
import { assertNoPrototypeKeys, getByDotPath, getRawByDotPath, isPrototypeKey, splitDotPath } from "./dot-path.js";
import { runQuery, DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT } from "./query-engine.js";
import { validateMutationArgs } from "./validate.js";
import { isReservedKey, resolveDataFile } from "./path-guard.js";
import {
  DataFileCorruptedError,
  ForbiddenKeyError,
  ManifestStaleError,
  UnknownEntryError,
  VersionConflictError,
  type DataChangeEvent,
  type DataOrigin,
  type DataStore,
  type ManifestMutation,
  type MutateResult,
  type OutlineResult,
  type QueryResult,
  type ReadResult,
  type WriteResult,
} from "./types.js";

const MAX_FILE_SIZE = 20 * 1024 * 1024;
const IDEMPOTENCY_CACHE_CAPACITY = 1024;

interface LoadedDoc {
  doc: Record<string, unknown>;
  version: string;
  existed: boolean;
}

export interface CreateDataStoreOptions {
  projectRoot: string;
  fsPort: FsPort;
  fileWriteMutex: FileWriteMutex;
  logger: Logger;
}

export function createDataStore(opts: CreateDataStoreOptions): DataStore {
  const projectRoot = opts.projectRoot;
  const fsPort = opts.fsPort;
  const mutex = opts.fileWriteMutex;
  const logger = opts.logger;
  const outlineCache = new OutlineCache(64);
  const changeHandlers = new Set<(e: DataChangeEvent) => void>();
  const idempotencyCache = new Map<string, unknown>();
  const utf8Decoder = new TextDecoder();
  const utf8Encoder = new TextEncoder();

  function tmpRelFor(relPath: string): string {
    const idx = relPath.lastIndexOf("/");
    const dir = idx === -1 ? "" : relPath.slice(0, idx);
    const name = idx === -1 ? relPath : relPath.slice(idx + 1);
    return dir === "" ? `.${name}.spdata.tmp` : `${dir}/.${name}.spdata.tmp`;
  }

  async function loadDoc(rel: string): Promise<LoadedDoc> {
    let buf: Uint8Array;
    try {
      buf = await fsPort.readBinaryFile(rel);
    } catch (err) {
      if (isMissingFileError(err)) {
        return { doc: {}, version: await sha256Hex(new Uint8Array(0)), existed: false };
      }
      throw err;
    }
    if (buf.length > MAX_FILE_SIZE) {
      throw new Error(`data file exceeds 20MB limit: ${rel}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(utf8Decoder.decode(buf));
    } catch {
      throw new DataFileCorruptedError(rel);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new DataFileCorruptedError(rel);
    }
    return { doc: parsed as Record<string, unknown>, version: await sha256Hex(buf), existed: true };
  }

  let pendingEvents: DataChangeEvent[] = [];

  function flushEvents(): void {
    const events = pendingEvents;
    pendingEvents = [];
    for (const event of events) {
      for (const handler of changeHandlers) {
        try {
          handler(event);
        } catch (err) {
          logger.warn({ err, file: event.file }, "data change handler failed");
        }
      }
    }
  }

  async function persistLocked(
    rel: string,
    doc: Record<string, unknown>,
    origin: DataOrigin,
    summary?: string,
  ): Promise<string> {
    const content = JSON.stringify(doc, null, 2);
    const bytes = utf8Encoder.encode(content);
    if (bytes.length > MAX_FILE_SIZE) {
      throw new Error(`data file exceeds 20MB limit: ${rel}`);
    }
    await fsPort.mkdirp(dirname(rel));
    if (fsPort.capabilities.atomicRename) {
      const tmp = tmpRelFor(rel);
      await fsPort.writeBinaryFile(tmp, bytes);
      await fsPort.rename(tmp, rel);
    } else {
      await fsPort.writeBinaryFile(rel, bytes);
    }
    const version = await sha256Hex(bytes);
    outlineCache.invalidateFile(rel);
    pendingEvents.push({
      file: rel,
      version,
      origin,
      ...(summary !== undefined ? { summary } : {}),
    });
    return version;
  }

  function rememberIdempotent(rel: string, key: string | undefined, result: unknown): void {
    if (key === undefined) return;
    const cacheKey = `${rel}\0${key}`;
    if (idempotencyCache.has(cacheKey)) idempotencyCache.delete(cacheKey);
    idempotencyCache.set(cacheKey, result);
    while (idempotencyCache.size > IDEMPOTENCY_CACHE_CAPACITY) {
      const oldest = idempotencyCache.keys().next().value;
      if (oldest === undefined) break;
      idempotencyCache.delete(oldest);
    }
  }

  function recallIdempotent(rel: string, key: string | undefined): unknown {
    if (key === undefined) return undefined;
    const cacheKey = `${rel}\0${key}`;
    const value = idempotencyCache.get(cacheKey);
    if (value !== undefined) {
      idempotencyCache.delete(cacheKey);
      idempotencyCache.set(cacheKey, value);
    }
    return value;
  }

  async function writeRaw(
    file: string,
    key: string,
    apply: (doc: Record<string, unknown>) => boolean,
    ifVersion: string | undefined,
  ): Promise<WriteResult> {
    if (typeof key !== "string" || !key) throw new Error("key must be a non-empty string");
    if (isReservedKey(key)) throw new ForbiddenKeyError(key);
    const rel = resolveDataFile(projectRoot, file);
    const result = await mutex.run(rel, async () => {
      const loaded = await loadDoc(rel);
      if (ifVersion !== undefined && loaded.version !== ifVersion) {
        throw new VersionConflictError(loaded.version);
      }
      const changed = apply(loaded.doc);
      if (!changed) return { version: loaded.version };
      const version = await persistLocked(rel, loaded.doc, "sdk");
      return { version };
    });
    flushEvents();
    return result;
  }

  function manifestQueriesOf(raw: unknown): Record<string, unknown> {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw) || !Object.hasOwn(raw, "queries")) {
      return {};
    }
    const queries = (raw as { queries?: unknown }).queries;
    return typeof queries === "object" && queries !== null && !Array.isArray(queries)
      ? (queries as Record<string, unknown>)
      : {};
  }

  function manifestMutationsOf(raw: unknown): Record<string, unknown> {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw) || !Object.hasOwn(raw, "mutations")) {
      return {};
    }
    const mutations = (raw as { mutations?: unknown }).mutations;
    return typeof mutations === "object" && mutations !== null && !Array.isArray(mutations)
      ? (mutations as Record<string, unknown>)
      : {};
  }

  function applyMutation(
    doc: Record<string, unknown>,
    mutation: ManifestMutation,
    args: Record<string, unknown>,
    entryName: string,
    validNames: string[],
  ): unknown {
    const validated = validateMutationArgs(mutation, args);
    const target = getByDotPath(doc, mutation.path);

    if (mutation.op === "append") {
      if (target.missing || !Array.isArray(target.value)) {
        throw new ManifestStaleError(entryName, "mutation", validNames);
      }
      const row: Record<string, unknown> = { ...validated.value };
      for (const [field, gen] of Object.entries(mutation.auto ?? {})) {
        if (field === mutation.match || isPrototypeKey(field)) continue;
        row[field] = gen === "uuid" ? uuid() : new Date().toISOString();
      }
      target.value.push(row);
      return row;
    }

    if (mutation.op === "update" || mutation.op === "remove") {
      if (target.missing || !Array.isArray(target.value)) {
        throw new ManifestStaleError(entryName, "mutation", validNames);
      }
      if (!mutation.match) throw new Error(`mutation "${mutation.op}" requires a match field`);
      const matchField = mutation.match;
      const matchValue = validated.value[matchField];
      const idx = target.value.findIndex(
        (r) =>
          typeof r === "object" &&
          r !== null &&
          !Array.isArray(r) &&
          Object.hasOwn(r, matchField) &&
          (r as Record<string, unknown>)[matchField] === matchValue,
      );
      if (idx < 0) {
        throw new Error(`no entry with ${matchField}=${JSON.stringify(matchValue)} in ${mutation.path}`);
      }
      if (mutation.op === "remove") {
        const [removed] = target.value.splice(idx, 1);
        return removed;
      }
      const row = target.value[idx] as Record<string, unknown>;
      for (const [field, value] of Object.entries(validated.value)) {
        if (field === matchField || isPrototypeKey(field)) continue;
        row[field] = value;
      }
      for (const [field, gen] of Object.entries(mutation.auto ?? {})) {
        if (field === matchField || isPrototypeKey(field) || Object.hasOwn(validated.value, field)) continue;
        row[field] = gen === "uuid" ? uuid() : new Date().toISOString();
      }
      return row;
    }

    if (mutation.op === "set") {
      const segments = splitDotPath(mutation.path);
      if (!segments) {
        throw new ManifestStaleError(entryName, "mutation", validNames);
      }
      const leaf = segments[segments.length - 1];
      const parentPath = segments.length > 1 ? segments.slice(0, -1).join(".") : ".";
      const parent = getRawByDotPath(doc, parentPath);
      if (parent.missing || typeof parent.value !== "object" || parent.value === null || Array.isArray(parent.value)) {
        throw new ManifestStaleError(entryName, "mutation", validNames);
      }
      const parentObj = parent.value as Record<string, unknown>;
      const patch: Record<string, unknown> = { ...validated.value };
      for (const [field, gen] of Object.entries(mutation.auto ?? {})) {
        if (isPrototypeKey(field)) continue;
        patch[field] = gen === "uuid" ? uuid() : new Date().toISOString();
      }
      const existing = Object.hasOwn(parentObj, leaf) ? parentObj[leaf] : undefined;
      parentObj[leaf] = {
        ...(typeof existing === "object" && existing !== null && !Array.isArray(existing) ? existing : {}),
        ...patch,
      };
      return parentObj[leaf];
    }

    throw new Error(`unsupported mutation op: ${mutation.op}`);
  }

  async function mutateImpl(
    rel: string,
    name: string,
    args: Record<string, unknown>,
    opts: { idempotencyKey?: string; origin?: DataOrigin } | undefined,
  ): Promise<MutateResult> {
    const origin: DataOrigin = opts?.origin ?? "agent";
    const idemKey = opts?.idempotencyKey !== undefined ? `${name}\0${opts.idempotencyKey}` : undefined;
    const cached = recallIdempotent(rel, idemKey);
    if (cached !== undefined) return cached as MutateResult;

    const result = await mutex.run(rel, async () => {
      const inFlight = recallIdempotent(rel, idemKey);
      if (inFlight !== undefined) return inFlight as MutateResult;

      const loaded = await loadDoc(rel);
      const manifest = readManifestFromDoc(loaded.doc);
      if (!manifest) {
        const rawManifest = Object.hasOwn(loaded.doc, "$manifest") ? loaded.doc.$manifest : undefined;
        throw new UnknownEntryError(name, "mutation", Object.keys(manifestMutationsOf(rawManifest)));
      }
      const mutation = Object.hasOwn(manifest.mutations, name) ? manifest.mutations[name] : undefined;
      if (!mutation) {
        throw new UnknownEntryError(name, "mutation", Object.keys(manifest.mutations));
      }
      const health = checkManifestHealth(loaded.doc, manifest);
      if (health.staleMutations.includes(name)) {
        throw new ManifestStaleError(name, "mutation", Object.keys(manifest.mutations));
      }
      const result = applyMutation(loaded.doc, mutation, args, name, Object.keys(manifest.mutations));
      const version = await persistLocked(rel, loaded.doc, origin, name);
      const full = { version, result } satisfies MutateResult;
      rememberIdempotent(rel, idemKey, full);
      return full;
    });
    flushEvents();
    return result;
  }

  const store: DataStore = {
    async outline(file): Promise<OutlineResult> {
      const rel = resolveDataFile(projectRoot, file);
      let sizeBytes = 0;
      let buf: Uint8Array;
      try {
        buf = await fsPort.readBinaryFile(rel);
        sizeBytes = buf.length;
      } catch (err) {
        if (!isMissingFileError(err)) throw err;
        buf = new Uint8Array(0);
      }
      if (buf.length > MAX_FILE_SIZE) {
        throw new Error(`data file exceeds 20MB limit: ${rel}`);
      }
      let doc: Record<string, unknown> = {};
      let parsed: unknown;
      try {
        parsed = buf.length > 0 ? JSON.parse(utf8Decoder.decode(buf)) : {};
      } catch {
        throw new DataFileCorruptedError(rel);
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new DataFileCorruptedError(rel);
      }
      doc = parsed as Record<string, unknown>;
      const version = await sha256Hex(buf);

      const manifest = readManifestFromDoc(doc);
      const health = checkManifestHealth(doc, manifest);
      const cached = outlineCache.get(rel, version);
      if (cached !== undefined) {
        return { file: rel, sizeBytes, version, outline: cached, health };
      }
      const outline = buildOutline(doc, { file: rel, version, sizeBytes, manifest, health });
      outlineCache.set(rel, version, outline);
      return { file: rel, sizeBytes, version, outline, health };
    },

    async read(file, opts): Promise<ReadResult> {
      const rel = resolveDataFile(projectRoot, file);
      if (opts.key !== undefined && opts.path !== undefined) {
        throw new Error("key and path are mutually exclusive");
      }
      const loaded = await loadDoc(rel);
      if (opts.ifVersion !== undefined) {
        if (loaded.version !== opts.ifVersion) {
          throw new VersionConflictError(loaded.version);
        }
        return { version: loaded.version, unchanged: true };
      }
      if (opts.key !== undefined) {
        if (typeof opts.key !== "string" || !opts.key) throw new Error("key must be a non-empty string");
        if (isReservedKey(opts.key)) throw new ForbiddenKeyError(opts.key);
        const value = Object.hasOwn(loaded.doc, opts.key) ? loaded.doc[opts.key] : null;
        return { version: loaded.version, value };
      }
      if (opts.path === undefined) {
        const o = await store.outline(file);
        return { version: o.version, note: "outline", value: o.outline };
      }
      const result = getByDotPath(loaded.doc, opts.path);
      if (result.missing) {
        return { version: loaded.version, value: null, note: `path not found: ${opts.path}` };
      }
      if (Array.isArray(result.value)) {
        const total = result.value.length;
        const offset = Math.max(opts.offset ?? 0, 0);
        const limit = Math.min(Math.max(opts.limit ?? DEFAULT_PAGE_LIMIT, 1), MAX_PAGE_LIMIT);
        const slice = result.value.slice(offset, offset + limit);
        return {
          version: loaded.version,
          value: slice,
          total,
          offset,
          limit,
          truncated: offset + slice.length < total,
          ...(total > offset + slice.length
            ? { note: `array sliced: ${offset}..${offset + slice.length} of ${total} — pass offset=${offset + slice.length} for next page` }
            : {}),
        };
      }
      return { version: loaded.version, value: result.value };
    },

    async query(file, name, params = {}, page): Promise<QueryResult> {
      const rel = resolveDataFile(projectRoot, file);
      const loaded = await loadDoc(rel);
      const manifest = readManifestFromDoc(loaded.doc);
      if (!manifest) {
        const raw = Object.hasOwn(loaded.doc, "$manifest") ? loaded.doc.$manifest : undefined;
        throw new UnknownEntryError(
          name,
          "query",
          raw === undefined ? [] : Object.keys(manifestQueriesOf(raw)),
        );
      }
      const query = Object.hasOwn(manifest.queries, name) ? manifest.queries[name] : undefined;
      if (!query) {
        throw new UnknownEntryError(name, "query", Object.keys(manifest.queries));
      }
      const health = checkManifestHealth(loaded.doc, manifest);
      if (health.staleQueries.includes(name)) {
        throw new ManifestStaleError(name, "query", Object.keys(manifest.queries));
      }
      const result = runQuery(loaded.doc, query, params, page);
      result.version = loaded.version;
      return result;
    },

    async mutate(file, name, args, opts): Promise<MutateResult> {
      const rel = resolveDataFile(projectRoot, file);
      return mutateImpl(rel, name, args, opts);
    },

    async rawSet(file, key, value, opts): Promise<WriteResult> {
      assertNoPrototypeKeys(value);
      return writeRaw(
        file,
        key,
        (doc) => {
          if (Object.hasOwn(doc, key) && deepEqual(doc[key], value)) return false;
          doc[key] = value;
          return true;
        },
        opts?.ifVersion,
      );
    },

    async rawDelete(file, key, opts): Promise<WriteResult> {
      return writeRaw(
        file,
        key,
        (doc) => {
          if (!Object.hasOwn(doc, key)) return false;
          delete doc[key];
          return true;
        },
        opts?.ifVersion,
      );
    },

    onChange(handler) {
      changeHandlers.add(handler);
      return () => changeHandlers.delete(handler);
    },
  };

  return store;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
