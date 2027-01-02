import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RpcErrorCode } from "@spherse/contracts";
import {
  AccessDeniedError,
  DataFileCorruptedError,
  DataValidationError,
  ForbiddenKeyError,
  ManifestStaleError,
  UnknownEntryError,
  VersionConflictError,
} from "@spherse/core";
import { dataGroup } from "../../../methods/data-group.js";
import { mountGroup } from "../../../testing.js";
import { conn, dataOf, expectMethodMissing, projectPool, withoutPlugins, type GroupedProject } from "./support.js";

const DATA_METHODS = ["data.read", "data.query", "data.mutate", "data.rawSet", "data.rawDelete"];

const MANIFEST = {
  version: 1,
  queries: {
    listItems: {
      path: "items",
      identity: "id",
      params: {
        status: { type: "enum", values: ["open", "done"] },
      },
      defaultLimit: 10,
    },
  },
  mutations: {
    addItem: {
      op: "append",
      path: "items",
      fields: {
        title: { type: "string", required: true },
        status: { type: "enum", values: ["open", "done"], default: "open" },
      },
      auto: { id: "uuid" },
    },
  },
};

describe("rpc-data on a real core project", () => {
  const pool = projectPool();

  afterEach(() => pool.closeAll());

  async function openWithDataFile() {
    const project = await pool.open({ groups: [dataGroup] });
    await fs.writeFile(
      path.join(project.root, "board.data.json"),
      JSON.stringify({ score: 1, nested: { hp: 80 } }),
    );
    await fs.writeFile(path.join(project.root, "broken.data.json"), "{half");
    await fs.writeFile(path.join(project.root, "mut.data.json"), JSON.stringify({ $manifest: MANIFEST, items: [] }));
    return project;
  }

  const onDisk = async (project: GroupedProject, file: string): Promise<Record<string, unknown>> =>
    JSON.parse(await fs.readFile(path.join(project.root, file), "utf8"));

  it("registers exactly the four data methods as an optional group", async () => {
    const project = await openWithDataFile();

    expect(dataGroup).toMatchObject({ name: "rpc-data", inject: ["data"], optional: true });
    expect([...project.rpc.methods.keys()]).toEqual(DATA_METHODS);
  });

  it("data.read returns values with versions, supports dot paths and honours ifVersion", async () => {
    const project = await openWithDataFile();

    const first = dataOf<{ version: string; value: unknown }>(
      await project.call("data.read", { file: "board.data.json", key: "score" }),
    );
    expect(first.value).toBe(1);
    expect(first.version).toMatch(/^[0-9a-f]{64}$/);

    const nested = dataOf<{ version: string; value: unknown }>(
      await project.call("data.read", { file: "board.data.json", path: "nested" }),
    );
    expect(nested.value).toEqual({ hp: 80 });

    expect(
      dataOf(await project.call("data.read", { file: "board.data.json", path: "nested", ifVersion: nested.version })),
    ).toMatchObject({ unchanged: true });
    await project.call("data.rawSet", { file: "board.data.json", key: "score", value: 2 });
    expect(
      dataOf(await project.call("data.read", { file: "board.data.json", path: "nested", ifVersion: nested.version })),
    ).toMatchObject({ value: { hp: 80 } });
    expect(await project.call("data.read", { file: "board.data.json", limit: 0 })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for data.read" },
    });
  });

  it("maps data store failures to their wire codes", async () => {
    const project = await openWithDataFile();

    expect(await project.call("data.read", { file: "broken.data.json", key: "a" })).toEqual({
      type: "result",
      id: expect.any(Number),
      ok: false,
      error: { code: RpcErrorCode.AppInvalidState, message: expect.any(String), data: { code: "file_corrupted" } },
    });

    const unknown = await project.call("data.mutate", { file: "mut.data.json", name: "nope" });
    expect(unknown).toMatchObject({
      ok: false,
      error: { code: RpcErrorCode.AppNotFound, data: { code: "unknown_entry", validNames: ["addItem"] } },
    });

    const invalid = await project.call("data.mutate", { file: "mut.data.json", name: "addItem", args: {} });
    expect(invalid).toMatchObject({
      ok: false,
      error: { code: RpcErrorCode.InvalidParams, data: { code: "validation_failed" } },
    });
    expect((invalid.error?.data as { fields?: unknown }).fields).toBeDefined();

    const denied = await project.call("data.rawSet", { file: ".spherse/secret.data.json", key: "a", value: 1 });
    expect(denied).toMatchObject({ ok: false, error: { code: RpcErrorCode.InvalidParams } });

    const notData = await project.call("data.read", { file: "notes.txt", key: "a" });
    expect(notData).toMatchObject({ ok: false, error: { code: RpcErrorCode.InvalidParams } });
    expect(await onDisk(project, "mut.data.json")).toEqual({ $manifest: MANIFEST, items: [] });
  });

  it("data.mutate runs manifest mutations with the sdk origin and dedupes idempotent retries", async () => {
    const project = await openWithDataFile();

    const params = { file: "mut.data.json", name: "addItem", args: { title: "x" }, idempotencyKey: "k1" };
    const first = dataOf<{ result: { title: string; id: string } }>(await project.call("data.mutate", params));
    expect(first.result.title).toBe("x");
    expect(first.result.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await onDisk(project, "mut.data.json")).toMatchObject({ items: [{ title: "x" }] });

    const second = dataOf<{ result: unknown }>(await project.call("data.mutate", params));
    expect(second.result).toEqual(first.result);
    expect(await onDisk(project, "mut.data.json")).toMatchObject({ items: [{ title: "x" }] });

    const currentVersion = dataOf<{ version: string }>(
      await project.call("data.read", { file: "mut.data.json", path: "items" }),
    ).version;
    const matched = dataOf<{ version: string; result: { title: string } }>(
      await project.call("data.mutate", {
        file: "mut.data.json",
        name: "addItem",
        args: { title: "y" },
        ifVersion: currentVersion,
      }),
    );
    expect(matched.result.title).toBe("y");

    const conflict = await project.call("data.mutate", {
      file: "mut.data.json",
      name: "addItem",
      args: { title: "z" },
      ifVersion: currentVersion,
    });
    expect(conflict).toMatchObject({
      ok: false,
      error: {
        code: RpcErrorCode.AppInvalidState,
        data: { code: "version_conflict", currentVersion: matched.version },
      },
    });

    const shortVersion = await project.call("data.mutate", {
      file: "mut.data.json",
      name: "addItem",
      args: { title: "bad" },
      ifVersion: "short",
    });
    expect(shortVersion).toMatchObject({
      ok: false,
      error: { code: RpcErrorCode.InvalidParams },
    });
  });

  it("data.query executes manifest queries with filtering and pagination on the real store", async () => {
    const project = await openWithDataFile();

    await project.call("data.mutate", { file: "mut.data.json", name: "addItem", args: { title: "a", status: "open" } });
    await project.call("data.mutate", { file: "mut.data.json", name: "addItem", args: { title: "b", status: "done" } });
    await project.call("data.mutate", { file: "mut.data.json", name: "addItem", args: { title: "c", status: "open" } });

    const page1 = dataOf<{
      version: string;
      value: Array<{ title: string; status: string }>;
      total: number;
      count: number;
      pagination: string;
      nextAfter?: string;
    }>(await project.call("data.query", { file: "mut.data.json", name: "listItems", params: { status: "open" }, limit: 1 }));
    expect(page1.total).toBe(2);
    expect(page1.count).toBe(1);
    expect(page1.value[0].title).toBe("a");
    expect(page1.nextAfter).toBeDefined();

    const page2 = dataOf<{ value: Array<{ title: string }>; count: number; nextAfter?: string }>(
      await project.call("data.query", {
        file: "mut.data.json",
        name: "listItems",
        params: { status: "open" },
        limit: 1,
        after: page1.nextAfter,
      }),
    );
    expect(page2.count).toBe(1);
    expect(page2.value[0].title).toBe("c");
    expect(page2.nextAfter).toBeUndefined();

    const missing = await project.call("data.query", { file: "mut.data.json", name: "nope" });
    expect(missing).toMatchObject({
      ok: false,
      error: { code: RpcErrorCode.AppNotFound, data: { code: "unknown_entry", validNames: ["listItems"] } },
    });
  });

  it("data.rawSet and data.rawDelete write through with optimistic version checks", async () => {
    const project = await openWithDataFile();

    expect(dataOf(await project.call("data.rawSet", { file: "game.data.json", key: "score", value: 42 }))).toMatchObject({
      version: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(await onDisk(project, "game.data.json")).toEqual({ score: 42 });

    const denied = await project.call("data.rawSet", { file: "game.data.json", key: "$manifest", value: {} });
    expect(denied).toMatchObject({
      ok: false,
      error: { code: RpcErrorCode.AppAccessDenied, data: { code: "forbidden_key" } },
    });

    const stale = dataOf<{ version: string }>(
      await project.call("data.read", { file: "game.data.json", key: "score" }),
    ).version;
    await project.call("data.rawSet", { file: "game.data.json", key: "score", value: 43 });
    const conflict = await project.call("data.rawSet", {
      file: "game.data.json",
      key: "score",
      value: 44,
      ifVersion: stale,
    });
    expect(conflict).toMatchObject({
      ok: false,
      error: { code: RpcErrorCode.AppInvalidState, data: { code: "version_conflict" } },
    });
    expect((conflict.error?.data as { currentVersion: string }).currentVersion).toMatch(/^[0-9a-f]{64}$/);
    expect(await onDisk(project, "game.data.json")).toEqual({ score: 43 });

    await project.call("data.rawSet", { file: "game.data.json", key: "temp", value: "x" });
    expect(dataOf(await project.call("data.rawDelete", { file: "game.data.json", key: "temp" }))).toMatchObject({
      version: expect.any(String),
    });
    expect(await onDisk(project, "game.data.json")).not.toHaveProperty("temp");
  });

  it("maps a stale manifest to AppInvalidState with the valid names", async () => {
    const project = await pool.open({ groups: [dataGroup] });
    await fs.writeFile(
      path.join(project.root, "stale.data.json"),
      JSON.stringify({
        $manifest: {
          version: 1,
          mutations: { addItem: { op: "append", path: "gone", fields: { title: { type: "string" } } } },
        },
        items: [],
      }),
    );

    expect(await project.call("data.mutate", { file: "stale.data.json", name: "addItem", args: { title: "x" } })).toEqual({
      type: "result",
      id: expect.any(Number),
      ok: false,
      error: {
        code: RpcErrorCode.AppInvalidState,
        message: expect.any(String),
        data: { code: "manifest_stale", validNames: ["addItem"] },
      },
    });
  });

  it("answers -32601 instead of 102 while the data plugin is absent and follows the plugin afterwards", async () => {
    const removal = withoutPlugins("data");
    const project = await pool.open({ groups: [dataGroup], plugins: removal.plugins });
    await fs.writeFile(path.join(project.root, "board.data.json"), JSON.stringify({ score: 1 }));
    expect(removal.removed.map((component) => component.name)).toEqual(["data"]);

    expect(project.rpc.methods.size).toBe(0);
    expectMethodMissing(await project.call("data.read", { file: "board.data.json", key: "score" }), "data.read");
    expectMethodMissing(await project.call("data.rawDelete", { file: "board.data.json", key: "score" }), "data.rawDelete");
    expect(dataGroup.methodSchemas.size).toBe(DATA_METHODS.length);
    expect(await project.call("data.read", { file: "board.data.json", limit: 0 })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for data.read" },
    });

    const plugin = project.handle.ctx.use(removal.removed[0]);
    await plugin;

    expect([...project.rpc.methods.keys()]).toEqual(DATA_METHODS);
    expect(dataOf(await project.call("data.read", { file: "board.data.json", key: "score" }))).toMatchObject({ value: 1 });
    expect(dataOf(await project.call("data.rawSet", { file: "late.data.json", key: "k", value: 1 }))).toMatchObject({
      version: expect.any(String),
    });
    expect(await onDisk(project, "late.data.json")).toEqual({ k: 1 });

    await plugin.dispose();

    expect(project.rpc.methods.size).toBe(0);
    expectMethodMissing(await project.call("data.read", { file: "board.data.json", key: "score" }), "data.read");
  });
});

describe("rpc-data error mapping", () => {
  it.each([
    [
      new VersionConflictError("v99"),
      RpcErrorCode.AppInvalidState,
      { code: "version_conflict", currentVersion: "v99" },
    ],
    [
      new UnknownEntryError("nope", "mutation", ["addItem"]),
      RpcErrorCode.AppNotFound,
      { code: "unknown_entry", validNames: ["addItem"] },
    ],
    [
      new ManifestStaleError("addItem", "mutation", ["addItem"]),
      RpcErrorCode.AppInvalidState,
      { code: "manifest_stale", validNames: ["addItem"] },
    ],
    [
      new DataValidationError("title is required", { title: "required" }),
      RpcErrorCode.InvalidParams,
      { code: "validation_failed", fields: { title: "required" } },
    ],
    [new DataFileCorruptedError("board.data.json"), RpcErrorCode.AppInvalidState, { code: "file_corrupted" }],
    [new ForbiddenKeyError("$manifest"), RpcErrorCode.AppAccessDenied, { code: "forbidden_key" }],
    [new AccessDeniedError("denied"), RpcErrorCode.AppAccessDenied, { code: "access_denied" }],
    [new Error("anything else"), RpcErrorCode.InvalidParams, { code: "bad_request" }],
  ])("maps $name to $1", async (failure, code, data) => {
    const store = {
      read: vi.fn(async () => {
        throw failure;
      }),
      query: vi.fn(async () => {
        throw failure;
      }),
      mutate: vi.fn(async () => {
        throw failure;
      }),
      rawSet: vi.fn(async () => {
        throw failure;
      }),
      rawDelete: vi.fn(async () => {
        throw failure;
      }),
    };
    const mounted = await mountGroup(dataGroup, { services: { data: store } });
    const ref = { projectId: "p1", file: "board.data.json", key: "score" };

    for (const method of DATA_METHODS) {
      const entry = mounted.methods.get(method);
      if (!entry) throw new Error(`${method} missing`);
      await expect(entry.handler({ ...ref, name: "addItem" }, conn)).rejects.toMatchObject({ code, data });
    }
    expect(store.read).toHaveBeenCalledTimes(1);
    expect(store.query).toHaveBeenCalledTimes(1);
    expect(store.mutate).toHaveBeenCalledTimes(1);
    expect(store.rawSet).toHaveBeenCalledTimes(1);
    expect(store.rawDelete).toHaveBeenCalledTimes(1);
    await mounted.dispose();
  });

  it("forwards the sdk origin and the optional filters to the store", async () => {
    const read = vi.fn(async () => ({ version: "v1", value: 1 }));
    const query = vi.fn(async () => ({ version: "v1", value: [], total: 0, count: 0, pagination: "cursor" as const }));
    const mutate = vi.fn(async () => ({ version: "v2", result: { done: true } }));
    const rawSet = vi.fn(async () => ({ version: "v3" }));
    const rawDelete = vi.fn(async () => ({ version: "v4" }));
    const mounted = await mountGroup(dataGroup, { services: { data: { read, query, mutate, rawSet, rawDelete } } });
    const ref = { projectId: "p1", file: "todos" };

    expect(await mounted.methods.get("data.read")?.handler({ ...ref, key: "a1", limit: 5 }, conn)).toEqual({
      version: "v1",
      value: 1,
    });
    expect(read).toHaveBeenCalledExactlyOnceWith("todos", { key: "a1", limit: 5 });
    expect(await mounted.methods.get("data.read")?.handler(ref, conn)).toEqual({ version: "v1", value: 1 });
    expect(read).toHaveBeenLastCalledWith("todos", {});

    expect(
      await mounted.methods.get("data.query")?.handler({ ...ref, name: "list", params: { status: "open" }, limit: 10, after: "cur" }, conn),
    ).toEqual({ version: "v1", value: [], total: 0, count: 0, pagination: "cursor" });
    expect(query).toHaveBeenCalledExactlyOnceWith("todos", "list", { status: "open" }, { limit: 10, after: "cur" });
    await mounted.methods.get("data.query")?.handler({ ...ref, name: "list" }, conn);
    expect(query).toHaveBeenLastCalledWith("todos", "list", {}, undefined);

    expect(
      await mounted.methods.get("data.mutate")?.handler(
        { ...ref, name: "add", args: { x: 1 }, idempotencyKey: "k1", ifVersion: "12345678" },
        conn,
      ),
    ).toEqual({ version: "v2", result: { done: true } });
    expect(mutate).toHaveBeenCalledExactlyOnceWith(
      "todos",
      "add",
      { x: 1 },
      { origin: "sdk", idempotencyKey: "k1", ifVersion: "12345678" },
    );
    await mounted.methods.get("data.mutate")?.handler({ ...ref, name: "add" }, conn);
    expect(mutate).toHaveBeenLastCalledWith("todos", "add", {}, { origin: "sdk" });

    expect(await mounted.methods.get("data.rawSet")?.handler({ ...ref, key: "a1", value: 42, ifVersion: "12345678" }, conn)).toEqual({
      version: "v3",
    });
    expect(rawSet).toHaveBeenCalledExactlyOnceWith("todos", "a1", 42, { ifVersion: "12345678" });
    expect(await mounted.methods.get("data.rawDelete")?.handler({ ...ref, key: "a1" }, conn)).toEqual({ version: "v4" });
    expect(rawDelete).toHaveBeenCalledExactlyOnceWith("todos", "a1", {});
    await mounted.dispose();
  });
});
