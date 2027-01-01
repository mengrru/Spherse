import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NodeFsPort } from "@spherse/storage/node";
import { createDataStore } from "../../../plugins/data/data-store.js";
import {
  getByDotPath,
  getRawByDotPath,
  isReservedSegment,
  splitDotPath,
  stripReservedKeys,
} from "../../../plugins/data/dot-path.js";
import { checkManifestHealth, parseManifest, readManifestFromDoc } from "../../../plugins/data/manifest.js";
import { buildOutline } from "../../../plugins/data/outline.js";
import { isReservedKey, resolveDataFile } from "../../../plugins/data/path-guard.js";
import { runQuery } from "../../../plugins/data/query-engine.js";
import {
  DataValidationError,
  ForbiddenKeyError,
  ManifestStaleError,
  UnknownEntryError,
} from "../../../plugins/data/types.js";
import { validateMutationArgs, validateQueryParams } from "../../../plugins/data/validate.js";
import { createSilentLogger } from "../../../logger.js";
import { FileWriteMutex } from "../../../utils/file-write-mutex.js";

describe("dot-path prototype-chain hardening", () => {
  it("treats __proto__, constructor, and prototype as reserved segments", () => {
    for (const seg of ["__proto__", "constructor", "prototype", "$manifest"]) {
      expect(isReservedSegment(seg)).toBe(true);
      expect(isReservedKey(seg)).toBe(true);
      expect(splitDotPath(seg)).toBeNull();
      expect(splitDotPath(`a.${seg}.b`)).toBeNull();
    }
  });

  it("never resolves Object.prototype properties via getByDotPath or getRawByDotPath", () => {
    const doc = { stats: { hp: 100 } };
    for (const p of [
      "__proto__",
      "__proto__.polluted",
      "constructor",
      "constructor.prototype",
      "prototype",
      "toString",
      "valueOf",
      "hasOwnProperty",
      "stats.toString",
      "stats.__proto__",
      "stats.constructor",
    ]) {
      expect(getByDotPath(doc, p)).toEqual({ value: undefined, missing: true });
      expect(getRawByDotPath(doc, p)).toEqual({ value: undefined, missing: true });
    }
  });

  it("strips __proto__, constructor, prototype, and $ keys in stripReservedKeys without setting prototype", () => {
    const raw = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":"x","prototype":"y","$manifest":{"version":1},"ok":42}',
    ) as Record<string, unknown>;
    const stripped = stripReservedKeys(raw);
    expect(stripped).toEqual({ ok: 42 });
    expect(Object.getPrototypeOf(stripped)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("path-guard NTFS and case hardening", () => {
  const root = "/tmp/spdata-guard";

  it("rejects .spherse variants with mixed case, trailing dots/spaces, and NTFS ADS", () => {
    for (const bad of [
      ".Spherse/x.data.json",
      ".spherse./x.data.json",
      ".spherse /x.data.json",
      ".spherse::$DATA/x.data.json",
      ".spherse./data/cards/card.data.json",
      ".Spherse/data/cards/card.data.json",
      "sub/../.spherse./x.data.json",
    ]) {
      expect(() => resolveDataFile(root, bad)).toThrow(/\.spherse/);
    }
  });

  it("still allows exact lowercase .spherse/data/cards/*.data.json (including ./ and // forms) and regular user data files", () => {
    expect(resolveDataFile(root, ".spherse/data/cards/c1.data.json")).toBe(".spherse/data/cards/c1.data.json");
    expect(resolveDataFile(root, "./.spherse/data/cards/c1.data.json")).toBe(".spherse/data/cards/c1.data.json");
    expect(resolveDataFile(root, ".spherse//data/cards/c1.data.json")).toBe(".spherse/data/cards/c1.data.json");
    expect(resolveDataFile(root, "game.data.json")).toBe("game.data.json");
  });
});

describe("manifest, validate, query-engine, and outline prototype hardening", () => {
  it("parseManifest drops prototype-key queries, mutations, fields, defaults, and non-object blocks without throwing", () => {
    const raw = JSON.parse(
      JSON.stringify({
        version: 1,
        queries: {
          toString: { path: "todos" },
          good: {
            path: "todos",
            identity: "id",
            params: {
              status: { type: "enum", values: ["open"] },
              sort: { type: "field", default: "constructor" },
              okSort: { type: "field", default: "title" },
            },
          },
          badIdentity: { path: "todos", identity: "__proto__" },
        },
        mutations: {
          badSetRoot: { op: "set", path: ".", fields: { a: { type: "string" } } },
          badDefault: {
            op: "append",
            path: "todos",
            fields: {
              nested: { type: "string", default: JSON.parse('{"__proto__":{"p":1}}') },
            },
          },
          badMatch: { op: "update", path: "todos", match: "constructor" },
          badAuto: { op: "append", path: "todos", auto: { prototype: "uuid" } },
          good: { op: "append", path: "todos", fields: { title: { type: "string", required: true } } },
        },
      }),
    ) as Record<string, unknown>;
    const rawQueries = raw.queries as Record<string, unknown>;
    Object.defineProperty(rawQueries, "__proto__", {
      value: { path: "todos" },
      enumerable: true,
      configurable: true,
    });
    const rawMutations = raw.mutations as Record<string, unknown>;
    Object.defineProperty(rawMutations, "__proto__", {
      value: { op: "set", path: "stats" },
      enumerable: true,
      configurable: true,
    });

    const parsed = parseManifest(raw);
    expect(parsed).not.toBeNull();
    expect(Object.keys(parsed!.queries)).toEqual(["toString", "good"]);
    expect(parsed!.queries.good.params?.sort?.default).toBeUndefined();
    expect(parsed!.queries.good.params?.okSort?.default).toBe("title");
    expect(Object.keys(parsed!.mutations)).toEqual(["good"]);
    expect(Object.hasOwn(parsed!.queries, "__proto__")).toBe(false);
    expect(Object.hasOwn(parsed!.mutations, "__proto__")).toBe(false);
  });

  it("validateMutationArgs rejects own __proto__ key instead of silently dropping the error", () => {
    const mutation = {
      op: "append" as const,
      path: "todos",
      fields: { title: { type: "string" as const, required: true } },
    };
    const maliciousArgs = JSON.parse('{"title":"ok","__proto__":{"polluted":true}}') as Record<string, unknown>;
    expect(() => validateMutationArgs(mutation, maliciousArgs)).toThrow(DataValidationError);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("validateMutationArgs uses Object.hasOwn for args/auto/fields and rejects prototype keys on direct call", () => {
    const m = {
      op: "append" as const,
      path: "todos",
      fields: { toString: { type: "string" as const } },
      auto: { id: "uuid" as const },
    };
    expect(validateMutationArgs(m, {}).value).toEqual({});

    const badFieldMutation = {
      op: "append" as const,
      path: "todos",
      fields: JSON.parse('{"__proto__":{"type":"string","default":{"p":1}}}') as Record<
        string,
        { type: "string"; default: unknown }
      >,
    };
    expect(() => validateMutationArgs(badFieldMutation, {})).toThrow(DataValidationError);
  });

  it("validateQueryParams rejects prototype keys (even with null/undefined), unknown toString, and prototype sort fields", () => {
    const query = {
      path: "todos",
      identity: "id",
      params: {
        status: { type: "enum" as const, values: ["open", "done"] },
        sort: { type: "field" as const },
      },
    };
    expect(() => validateQueryParams(query, { toString: "foo" })).toThrow(DataValidationError);
    expect(() => validateQueryParams(query, JSON.parse('{"__proto__":null}') as Record<string, unknown>)).toThrow(
      DataValidationError,
    );
    expect(() =>
      validateQueryParams(query, JSON.parse('{"__proto__":"x"}') as Record<string, unknown>),
    ).toThrow(DataValidationError);
    expect(() => validateQueryParams(query, { constructor: "x" })).toThrow(DataValidationError);
    expect(() => validateQueryParams(query, { sort: "__proto__" })).toThrow(DataValidationError);
    expect(() => validateQueryParams(query, { sort: "constructor" })).toThrow(DataValidationError);
    expect(() => validateQueryParams(query, { sort: "prototype" })).toThrow(DataValidationError);
    expect(() => validateQueryParams(query, { sort: "$secret" })).toThrow(DataValidationError);
  });

  it("runQuery does not read prototype properties during filter, sort, or cursor pagination", () => {
    const query = {
      path: "todos",
      identity: "id",
      params: {
        sort: { type: "field" as const },
        dir: { type: "enum" as const, values: ["asc", "desc"] },
      },
    };
    const doc = {
      todos: [
        { id: "a", title: "alpha" },
        { id: "b", title: "beta" },
      ],
    };
    const r = runQuery(doc, query, { sort: "toString", dir: "asc" });
    expect(r.value).toEqual(doc.todos);

    const stringSortQuery = {
      path: "todos",
      params: { sort: { type: "string" as const } },
    };
    const filtered = runQuery(doc, stringSortQuery, { sort: "alpha" });
    expect(filtered.value).toEqual([]);
  });

  it("buildOutline strips __proto__/constructor/prototype keys and never reads prototype during enum probing", () => {
    const doc = JSON.parse(
      '{"__proto__":{"evil":true},"todos":[{"id":"1","status":"open","__proto__":"bad"},{"id":"2","status":"open"}]}',
    ) as Record<string, unknown>;
    const outline = buildOutline(doc, {
      file: "x.data.json",
      version: "abcdef123456",
      sizeBytes: 128,
      manifest: null,
      health: { status: "absent", staleQueries: [], staleMutations: [] },
    });
    expect(outline).not.toContain("__proto__");
    expect(outline).not.toContain("evil");
  });

  it("rejects unknown field types, nested prototype args, and non-string param defaults", () => {
    const parsed = parseManifest({
      version: 1,
      queries: {
        q1: {
          path: "todos",
          params: {
            sort: { type: "field", default: 123 },
            badType: { type: "object" },
          },
        },
      },
      mutations: {
        badType: { op: "append", path: "todos", fields: { payload: { type: "object" } } },
        good: { op: "append", path: "todos", fields: { title: { type: "string", required: true } } },
      },
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.queries.q1.params?.sort?.default).toBeUndefined();
    expect(parsed!.queries.q1.params?.badType).toBeUndefined();
    expect(Object.keys(parsed!.mutations)).toEqual(["good"]);

    const directMutation = {
      op: "append" as const,
      path: "todos",
      fields: { payload: { type: "object" as unknown as "string" } },
    };
    expect(() =>
      validateMutationArgs(directMutation, { payload: JSON.parse('{"__proto__":{"p":1}}') as unknown }),
    ).toThrow(DataValidationError);
    expect(() => validateMutationArgs(directMutation, { payload: { safe: 1 } })).toThrow(DataValidationError);

    const directQuery = {
      path: "todos",
      params: { sort: { type: "field" as const, default: 123 as unknown as string } },
    };
    expect(() => validateQueryParams(directQuery, {})).not.toThrow();
    expect(validateQueryParams(directQuery, {}).values).toEqual({});
  });

  it("readManifestFromDoc and checkManifestHealth ignore inherited $manifest", () => {
    const proto = { $manifest: { version: 1, queries: {}, mutations: {} } };
    const child = Object.create(proto) as Record<string, unknown>;
    expect(readManifestFromDoc(child)).toBeNull();
    expect(checkManifestHealth(child, null).status).toBe("absent");
  });
});

describe("DataStore end-to-end prototype pollution protection", () => {
  let dir: string;
  let store: ReturnType<typeof createDataStore>;
  const FILE = "board.data.json";
  const abs = (f: string) => path.join(dir, f);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "spdata-sec-"));
    store = createDataStore({
      projectRoot: dir,
      fsPort: new NodeFsPort(dir),
      fileWriteMutex: new FileWriteMutex(),
      logger: createSilentLogger(),
    });
  });

  afterEach(async () => {
    delete (Object.prototype as Record<string, unknown>).polluted;
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("blocks set mutation targeting __proto__.polluted or constructor.prototype.polluted", async () => {
    await fs.writeFile(
      abs(FILE),
      JSON.stringify({
        $manifest: {
          version: 1,
          mutations: {
            pwn1: { op: "set", path: "__proto__.polluted", fields: { evil: { type: "boolean", required: true } } },
            pwn2: {
              op: "set",
              path: "constructor.prototype.polluted",
              fields: { evil: { type: "boolean", required: true } },
            },
            pwn3: { op: "set", path: "stats.__proto__", fields: { evil: { type: "boolean", required: true } } },
          },
        },
        stats: { hp: 10 },
      }),
    );

    await expect(store.mutate(FILE, "pwn1", { evil: true })).rejects.toThrow(ManifestStaleError);
    await expect(store.mutate(FILE, "pwn2", { evil: true })).rejects.toThrow(ManifestStaleError);
    await expect(store.mutate(FILE, "pwn3", { evil: true })).rejects.toThrow(ManifestStaleError);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("rejects __proto__, constructor, prototype in rawSet, rawDelete, and read(key) — including nested values", async () => {
    for (const key of ["__proto__", "constructor", "prototype"]) {
      await expect(store.rawSet(FILE, key, 1)).rejects.toThrow(ForbiddenKeyError);
      await expect(store.rawDelete(FILE, key)).rejects.toThrow(ForbiddenKeyError);
      await expect(store.read(FILE, { key })).rejects.toThrow(ForbiddenKeyError);
    }

    const nestedProto = JSON.parse('{"a":{"__proto__":{"polluted":true}}}') as unknown;
    const nestedCtor = { list: [{ constructor: { prototype: { polluted: true } } }] };
    const nestedPrototype = { nested: { prototype: { x: 1 } } };
    await expect(store.rawSet(FILE, "payload", nestedProto)).rejects.toThrow(ForbiddenKeyError);
    await expect(store.rawSet(FILE, "payload", nestedCtor)).rejects.toThrow(ForbiddenKeyError);
    await expect(store.rawSet(FILE, "payload", nestedPrototype)).rejects.toThrow(ForbiddenKeyError);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("does not leak prototype methods on read(key), rawDelete, query, or mutate", async () => {
    await fs.writeFile(
      abs(FILE),
      JSON.stringify({
        $manifest: { version: 1, queries: {}, mutations: {} },
        score: 1,
      }),
    );
    const changes: string[] = [];
    store.onChange((e) => changes.push(e.file));

    const r = await store.read(FILE, { key: "toString" });
    expect(r.value).toBeNull();

    const p = await store.read(FILE, { path: "toString" });
    expect(p.value).toBeNull();
    expect(p.note).toContain("path not found");

    await store.rawDelete(FILE, "toString");
    expect(changes).toEqual([]);

    await expect(store.query(FILE, "toString", {})).rejects.toThrow(UnknownEntryError);
    await expect(store.mutate(FILE, "toString", {})).rejects.toThrow(UnknownEntryError);
    await expect(store.mutate(FILE, "constructor", {})).rejects.toThrow(UnknownEntryError);

    await fs.writeFile(
      abs("cleaned.data.json"),
      '{"$manifest":{"version":1,"queries":{"__proto__":{"path":"todos"},"good":{"path":"todos"}}},"todos":[]}',
    );
    try {
      await store.query("cleaned.data.json", "missing", {});
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(UnknownEntryError);
      expect((err as UnknownEntryError).validNames).toEqual(["good"]);
    }
  });
});
