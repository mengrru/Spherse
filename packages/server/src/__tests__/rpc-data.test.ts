import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeTestProject, openTestProject, type TestProject } from "./test-core.js";

interface ResultFrame {
  type: string;
  id: number;
  ok: boolean;
  data?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

let tmpDir: string;
let project: TestProject;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spherse-rpc-data-"));
  project = await openTestProject(tmpDir, { projectName: "Data" });
  await fs.writeFile(
    path.join(tmpDir, "board.data.json"),
    JSON.stringify({ score: 1, nested: { hp: 80 } }),
  );
  await fs.writeFile(path.join(tmpDir, "broken.data.json"), "{half");
});

afterAll(async () => {
  await closeTestProject(project);
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function readOnDisk(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await fs.readFile(path.join(tmpDir, file), "utf8"));
}

describe("data.read", () => {
  it("returns the value for a key lookup", async () => {
    const frame = (await project.call("data.read", {
      file: "board.data.json",
      key: "score",
    })) as ResultFrame;
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(frame.data).toMatchObject({ value: 1 });
    expect((frame.data as { version: string }).version).toMatch(/^[0-9a-f]{64}$/);
  });

  it("supports dot-paths, reports unchanged for matching ifVersion, and returns fresh data when changed", async () => {
    const first = (await project.call("data.read", {
      file: "board.data.json",
      path: "nested",
    })) as ResultFrame;
    const version = (first.data as { version: string }).version;
    const same = (await project.call("data.read", {
      file: "board.data.json",
      path: "nested",
      ifVersion: version,
    })) as ResultFrame;
    expect(same).toMatchObject({ type: "result", ok: true });
    expect((same.data as { unchanged?: boolean }).unchanged).toBe(true);

    const updated = (await project.call("data.rawSet", {
      file: "board.data.json",
      key: "nested",
      value: { hp: 90 },
    })) as ResultFrame;
    const newVersion = (updated.data as { version: string }).version;
    const refreshed = (await project.call("data.read", {
      file: "board.data.json",
      path: "nested",
      ifVersion: version,
    })) as ResultFrame;
    expect(refreshed).toMatchObject({
      type: "result",
      ok: true,
      data: { version: newVersion, value: { hp: 90 } },
    });
    expect((refreshed.data as { unchanged?: boolean }).unchanged).toBeUndefined();
  });

  it("rejects schema violations with invalid params", async () => {
    const frame = (await project.call("data.read", {
      file: 123,
      key: "a",
    })) as ResultFrame;
    expect(frame).toMatchObject({ type: "result", ok: false, error: { code: -32602 } });
  });

  it("maps corrupted files to AppInvalidState file_corrupted", async () => {
    const frame = (await project.call("data.read", {
      file: "broken.data.json",
      key: "a",
    })) as ResultFrame;
    expect(frame).toMatchObject({ type: "result", ok: false, error: { code: 102 } });
    expect(frame.error?.data).toMatchObject({ code: "file_corrupted" });
  });
});

describe("data.mutate", () => {
  it("runs manifest mutations with sdk origin", async () => {
    await fs.writeFile(
      path.join(tmpDir, "mut.data.json"),
      JSON.stringify({
        $manifest: {
          version: 1,
          mutations: {
            addItem: {
              op: "append",
              path: "items",
              fields: { title: { type: "string", required: true } },
              auto: { id: "uuid" },
            },
          },
        },
        items: [],
      }),
    );
    const frame = (await project.call("data.mutate", {
      file: "mut.data.json",
      name: "addItem",
      args: { title: "x" },
    })) as ResultFrame;
    expect(frame).toMatchObject({ type: "result", ok: true });
    const result = (frame.data as { result: { title: string; id: string } }).result;
    expect(result.title).toBe("x");
    expect(result.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await readOnDisk("mut.data.json")).toMatchObject({ items: [{ title: "x" }] });
  });

  it("maps unknown entries to AppNotFound with validNames and validation failures to InvalidParams", async () => {
    await fs.writeFile(
      path.join(tmpDir, "mut2.data.json"),
      JSON.stringify({
        $manifest: {
          version: 1,
          mutations: {
            addItem: { op: "append", path: "items", fields: { title: { type: "string", required: true } } },
          },
        },
        items: [],
      }),
    );
    const unknown = (await project.call("data.mutate", {
      file: "mut2.data.json",
      name: "nope",
    })) as ResultFrame;
    expect(unknown).toMatchObject({ type: "result", ok: false, error: { code: 100 } });
    expect(unknown.error?.data).toMatchObject({ code: "unknown_entry", validNames: ["addItem"] });

    const invalid = (await project.call("data.mutate", {
      file: "mut2.data.json",
      name: "addItem",
      args: {},
    })) as ResultFrame;
    expect(invalid).toMatchObject({ type: "result", ok: false, error: { code: -32602 } });
    expect(invalid.error?.data).toMatchObject({ code: "validation_failed" });
  });

  it("dedupes retries that reuse an idempotencyKey", async () => {
    await fs.writeFile(
      path.join(tmpDir, "idem.data.json"),
      JSON.stringify({
        $manifest: {
          version: 1,
          mutations: {
            addItem: { op: "append", path: "items", fields: { title: { type: "string", required: true } } },
          },
        },
        items: [],
      }),
    );
    const params = {
      file: "idem.data.json",
      name: "addItem",
      args: { title: "once" },
      idempotencyKey: "k1",
    };
    const first = (await project.call("data.mutate", params)) as ResultFrame;
    const second = (await project.call("data.mutate", params)) as ResultFrame;
    expect(first).toMatchObject({ type: "result", ok: true });
    expect(second).toMatchObject({ type: "result", ok: true });
    expect((second.data as { result: unknown }).result).toEqual((first.data as { result: unknown }).result);
    expect(await readOnDisk("idem.data.json")).toMatchObject({ items: [{ title: "once" }] });
  });

  it("maps manifest staleness to AppInvalidState with validNames", async () => {
    await fs.writeFile(
      path.join(tmpDir, "stale.data.json"),
      JSON.stringify({
        $manifest: {
          version: 1,
          mutations: {
            addItem: { op: "append", path: "gone", fields: { title: { type: "string" } } },
          },
        },
        items: [],
      }),
    );
    const frame = (await project.call("data.mutate", {
      file: "stale.data.json",
      name: "addItem",
      args: { title: "x" },
    })) as ResultFrame;
    expect(frame).toMatchObject({ type: "result", ok: false, error: { code: 102 } });
    expect(frame.error?.data).toMatchObject({ code: "manifest_stale", validNames: ["addItem"] });
  });

  it("enforces optimistic concurrency with ifVersion and maps conflict to 102 version_conflict", async () => {
    await fs.writeFile(
      path.join(tmpDir, "cas.data.json"),
      JSON.stringify({
        $manifest: {
          version: 1,
          mutations: {
            addItem: { op: "append", path: "items", fields: { title: { type: "string", required: true } } },
          },
        },
        items: [],
      }),
    );
    const read = (await project.call("data.read", { file: "cas.data.json", path: "items" })) as ResultFrame;
    const v0 = (read.data as { version: string }).version;

    const ok = (await project.call("data.mutate", {
      file: "cas.data.json",
      name: "addItem",
      args: { title: "first" },
      ifVersion: v0,
    })) as ResultFrame;
    expect(ok).toMatchObject({ type: "result", ok: true });
    const v1 = (ok.data as { version: string }).version;

    const conflict = (await project.call("data.mutate", {
      file: "cas.data.json",
      name: "addItem",
      args: { title: "second" },
      ifVersion: v0,
    })) as ResultFrame;
    expect(conflict).toMatchObject({ type: "result", ok: false, error: { code: 102 } });
    expect(conflict.error?.data).toEqual({ code: "version_conflict", currentVersion: v1 });
    expect(await readOnDisk("cas.data.json")).toMatchObject({ items: [{ title: "first" }] });
  });
});

describe("data.rawSet", () => {
  it("creates files and rejects $ keys with AppAccessDenied forbidden_key", async () => {
    const set = (await project.call("data.rawSet", {
      file: "game.data.json",
      key: "score",
      value: 42,
    })) as ResultFrame;
    expect(set).toMatchObject({ type: "result", ok: true });
    expect(await readOnDisk("game.data.json")).toEqual({ score: 42 });

    const denied = (await project.call("data.rawSet", {
      file: "game.data.json",
      key: "$manifest",
      value: {},
    })) as ResultFrame;
    expect(denied).toMatchObject({ type: "result", ok: false, error: { code: 101 } });
    expect(denied.error?.data).toMatchObject({ code: "forbidden_key" });
  });

  it("maps stale ifVersion to AppInvalidState version_conflict with currentVersion", async () => {
    const first = (await project.call("data.read", {
      file: "game.data.json",
      key: "score",
    })) as ResultFrame;
    const staleVersion = (first.data as { version: string }).version;
    await project.call("data.rawSet", {
      file: "game.data.json",
      key: "score",
      value: 43,
    });
    const conflict = (await project.call("data.rawSet", {
      file: "game.data.json",
      key: "score",
      value: 44,
      ifVersion: staleVersion,
    })) as ResultFrame;
    expect(conflict).toMatchObject({ type: "result", ok: false, error: { code: 102 } });
    expect(conflict.error?.data).toMatchObject({ code: "version_conflict" });
    expect((conflict.error?.data as { currentVersion: string }).currentVersion).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("data.rawDelete", () => {
  it("removes keys from the document", async () => {
    await project.call("data.rawSet", {
      file: "game.data.json",
      key: "temp",
      value: "x",
    });
    const del = (await project.call("data.rawDelete", {
      file: "game.data.json",
      key: "temp",
    })) as ResultFrame;
    expect(del).toMatchObject({ type: "result", ok: true });
    expect(await readOnDisk("game.data.json")).not.toHaveProperty("temp");
  });
});

describe("data file name rules", () => {
  it("rejects .spherse paths and non-.data.json files with InvalidParams", async () => {
    const deniedPath = (await project.call("data.rawSet", {
      file: ".spherse/secret.data.json",
      key: "a",
      value: 1,
    })) as ResultFrame;
    expect(deniedPath).toMatchObject({ type: "result", ok: false, error: { code: -32602 } });

    const notDataFile = (await project.call("data.read", {
      file: "notes.txt",
      key: "a",
    })) as ResultFrame;
    expect(notDataFile).toMatchObject({ type: "result", ok: false, error: { code: -32602 } });

    const protoKey = (await project.call("data.rawSet", {
      file: "game.data.json",
      key: "__proto__",
      value: { polluted: true },
    })) as ResultFrame;
    expect(protoKey).toMatchObject({ type: "result", ok: false, error: { code: 101 } });
    expect(protoKey.error?.data).toMatchObject({ code: "forbidden_key" });

    const nestedProto = (await project.call("data.rawSet", {
      file: "game.data.json",
      key: "payload",
      value: JSON.parse('{"nested":{"__proto__":{"polluted":true}}}') as unknown,
    })) as ResultFrame;
    expect(nestedProto).toMatchObject({ type: "result", ok: false, error: { code: 101 } });
    expect(nestedProto.error?.data).toMatchObject({ code: "forbidden_key" });
  });
});
