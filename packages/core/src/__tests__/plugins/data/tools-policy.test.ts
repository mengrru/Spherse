import fs from "node:fs/promises";
import { firstText } from "../../helpers.js";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { llmAccessPolicy } from "../../../services/access/access-policy.js";
import { createDataStore } from "../../../plugins/data/data-store.js";
import { createMutateDataTool, createQueryDataTool, createReadDataTool } from "../../../plugins/data/tools.js";
import { NodeFsPort } from "../../../node/node-fs-port.js";
import { FileWriteMutex } from "../../../utils/file-write-mutex.js";
import { createSilentLogger } from "../../../logger.js";

const MANIFEST = {
  version: 1,
  queries: { listTodos: { path: "todos", identity: "id" } },
  mutations: {
    addTodo: {
      op: "append",
      path: "todos",
      fields: { title: { type: "string", required: true } },
      auto: { id: "uuid" },
    },
  },
} as const;

describe("data tools apply the access policy to the canonical path", () => {
  let projectRoot: string;
  const abs = (rel: string) => path.join(projectRoot, rel);
  const deniedDetails = { denied: true } as const;

  beforeEach(async () => {
    projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spdata-tools-"));
    for (const rel of ["notes/todos.data.json", "public.data.json"]) {
      await fs.mkdir(path.dirname(abs(rel)), { recursive: true });
      await fs.writeFile(abs(rel), JSON.stringify({ $manifest: MANIFEST, todos: [] }));
    }
  });

  afterEach(async () => {
    await fs.rm(projectRoot, { recursive: true, force: true });
  });

  const tools = () => {
    const store = createDataStore({
      projectRoot,
      fsPort: new NodeFsPort(projectRoot),
      fileWriteMutex: new FileWriteMutex(),
      logger: createSilentLogger(),
    });
    const getPolicy = () => llmAccessPolicy(projectRoot, ["notes"]);
    return {
      read: createReadDataTool(store, getPolicy),
      query: createQueryDataTool(store, getPolicy),
      mutate: createMutateDataTool(store, getPolicy),
    };
  };

  it.each([
    ["absolute", (rel: string) => abs(rel)],
    ["backslash", (rel: string) => rel.replace(/\//g, "\\")],
  ])("denies the %s spelling of a file under a denied directory for every data tool", async (_label, spell) => {
    const file = spell("notes/todos.data.json");
    const { read, query, mutate } = tools();

    const readResult = await read.execute("tc-1", { file }, undefined as never);
    expect(readResult.details).toMatchObject(deniedDetails);
    expect(firstText(readResult)).toContain("Access denied");
    expect(firstText(readResult)).not.toContain("listTodos");

    const queryResult = await query.execute("tc-2", { file, name: "listTodos" }, undefined as never);
    expect(queryResult.details).toMatchObject(deniedDetails);

    const mutateResult = await mutate.execute("tc-3", { file, name: "addTodo", args: { title: "sneaked" } }, undefined as never);
    expect(mutateResult.details).toMatchObject(deniedDetails);
    expect(JSON.parse(await fs.readFile(abs("notes/todos.data.json"), "utf8"))).toEqual({ $manifest: MANIFEST, todos: [] });
  });

  it("reads and mutates an allowed file given as an absolute in-root path", async () => {
    const { read, mutate } = tools();

    const outline = await read.execute("tc-1", { file: abs("public.data.json") }, undefined as never);
    expect(firstText(outline)).toContain("addTodo");

    const added = await mutate.execute(
      "tc-2",
      { file: abs("public.data.json"), name: "addTodo", args: { title: "done" } },
      undefined as never,
    );
    expect(added.details).toMatchObject({ path: abs("public.data.json") });
    const doc = JSON.parse(await fs.readFile(abs("public.data.json"), "utf8")) as { todos: unknown[] };
    expect(doc.todos).toHaveLength(1);
  });

  it.each([
    ["absolute", (rel: string) => abs(rel)],
    ["backslash", (rel: string) => rel.replace(/\//g, "\\")],
  ])("rejects the %s spelling of a data file inside .spherse", async (_label, spell) => {
    const { read } = tools();
    const result = await read.execute("tc-1", { file: spell(".spherse/cards/x.data.json") }, undefined as never);
    expect(result.details).toMatchObject({ error: true });
    expect(firstText(result)).toContain(".spherse");
  });
});
