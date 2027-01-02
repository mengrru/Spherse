import { afterEach, describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "../../helpers.js";
import { assistantMessage, toolCallMessage } from "../../host/sessions-helpers.js";
import { openHarness, sleep, texts, type Harness } from "../../host/plugins-helpers.js";
import { dataPlugin } from "../../../plugins/data/index.js";
import type { DataService } from "../../../plugins/data/data-service.js";
import type { DataChangeEvent } from "../../../plugins/data/types.js";

const PROFILE = `---
name: Data Agent
tools:
  - read_data
  - query_data
  - mutate_data
---

Data agent.`;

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
};

let harness: Harness | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.close();
  harness = undefined;
});

const dataOf = (h: Harness): DataService => {
  const data = h.opened.handle.ctx.get("data");
  if (!data) throw new Error("data service missing");
  return data;
};

const readDoc = async (h: Harness, file: string): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(h.opened.root, file)) as Record<string, unknown>;

const toolResults = async (h: Harness, sessionId: string) =>
  (await h.sessions().getSessionHistory(h.agentId, sessionId))
    .filter((message) => (message as { role?: string }).role === "toolResult") as unknown as Array<{
    toolName: string;
    content: unknown;
    details: unknown;
  }>;

async function runTool(h: Harness, sessionId: string, name: string, args: Record<string, unknown>) {
  h.stubs.scripted([toolCallMessage([{ id: `tc-${name}`, name, arguments: args }]), assistantMessage("done")]);
  await h.sessions().sendMessage(sessionId, `call ${name}`, [], () => {});
  const result = (await toolResults(h, sessionId)).at(-1);
  expect(result?.toolName).toBe(name);
  return { text: texts(result?.content), details: result?.details };
}

describe("dataPlugin", () => {
  it("registers read_data, query_data and mutate_data as whitelisted tools over the store the data service exposes", async () => {
    harness = await openHarness({ plugins: [dataPlugin], profile: PROFILE });
    const h = harness;
    await writeFile(
      h.opened.root,
      "board.data.json",
      JSON.stringify({ $manifest: MANIFEST, todos: [{ id: "e1", title: "exist" }] }),
    );
    const data = dataOf(h);
    const changes: DataChangeEvent[] = [];
    data.onChange((event) => changes.push(event));
    const sessionId = await h.sessions().createSession(h.agentId);
    expect(h.sessions().getTurnContext(sessionId).tools.map((tool) => tool.name)).toEqual([
      "read_data",
      "query_data",
      "mutate_data",
    ]);

    const outline = await runTool(h, sessionId, "read_data", { file: "board.data.json" });
    expect(outline.text).toContain("$manifest: healthy");
    expect(outline.text).toContain("mutation: addTodo(title!) → append todos");

    const mutated = await runTool(h, sessionId, "mutate_data", { file: "board.data.json", name: "addTodo", args: { title: "x" } });
    const row = JSON.parse(mutated.text) as { version: string; result: { title: string } };
    expect(row.result.title).toBe("x");
    expect((await readDoc(h, "board.data.json")).todos).toHaveLength(2);
    expect(changes).toEqual([{ file: "board.data.json", version: row.version, origin: "agent", summary: "addTodo" }]);

    expect(await data.read("board.data.json", { path: "todos" })).toMatchObject({ total: 2, version: row.version });
    const queried = await runTool(h, sessionId, "query_data", { file: "board.data.json", name: "listTodos" });
    expect(JSON.parse(queried.text)).toMatchObject({ total: 2, version: row.version });
    expect(queried.details).toMatchObject({ path: "board.data.json", version: row.version });

    const matched = await runTool(h, sessionId, "mutate_data", {
      file: "board.data.json",
      name: "addTodo",
      args: { title: "cas-ok" },
      ifVersion: row.version,
    });
    const matchedRow = JSON.parse(matched.text) as { version: string; result: { title: string } };
    expect(matchedRow.result.title).toBe("cas-ok");

    const stale = await runTool(h, sessionId, "mutate_data", {
      file: "board.data.json",
      name: "addTodo",
      args: { title: "cas-stale" },
      ifVersion: row.version,
    });
    expect(stale.details).toMatchObject({ path: "board.data.json", error: true });
    expect(stale.text).toContain("version conflict");
    expect(stale.text).toContain(matchedRow.version);

    const condChanged = await runTool(h, sessionId, "read_data", {
      file: "board.data.json",
      path: "todos",
      ifVersion: row.version,
    });
    const parsedCond = JSON.parse(condChanged.text) as { version: string; total: number; unchanged?: boolean };
    expect(parsedCond.unchanged).toBeUndefined();
    expect(parsedCond.version).toBe(matchedRow.version);
    expect(parsedCond.total).toBe(3);
  });

  it("does not mount data tools for a profile that does not whitelist them", async () => {
    harness = await openHarness({ plugins: [dataPlugin], profile: PROFILE.replace(/ {2}- (read_data|query_data|mutate_data)\n/g, "") });
    const sessionId = await harness.sessions().createSession(harness.agentId);

    expect(harness.sessions().getTurnContext(sessionId).tools).toEqual([]);
    expect(dataOf(harness)).toBeDefined();
  });

  it("reports validation and unknown-entry errors of the store through the tool result", async () => {
    harness = await openHarness({ plugins: [dataPlugin], profile: PROFILE });
    const h = harness;
    await writeFile(h.opened.root, "board.data.json", JSON.stringify({ $manifest: MANIFEST, todos: [] }));
    const sessionId = await h.sessions().createSession(h.agentId);

    const invalid = await runTool(h, sessionId, "mutate_data", { file: "board.data.json", name: "addTodo", args: {} });
    expect(invalid.text).toContain("title: required field missing");
    expect(invalid.details).toMatchObject({ path: "board.data.json", error: true });
    const unknown = await runTool(h, sessionId, "query_data", { file: "board.data.json", name: "nope" });
    expect(unknown.text).toContain("unknown query entry");
    const guard = await runTool(h, sessionId, "read_data", { file: ".spherse/secret.data.json" });
    expect(guard.text).toContain("data file must not live inside .spherse/");
    expect(await readDoc(h, "board.data.json")).toEqual({ $manifest: MANIFEST, todos: [] });
  });

  it("honors the project access policy: denied paths and registered path rules", async () => {
    harness = await openHarness({ plugins: [dataPlugin], profile: PROFILE });
    const h = harness;
    await writeFile(h.opened.root, "board.data.json", JSON.stringify({ $manifest: MANIFEST, todos: [] }));
    await writeFile(h.opened.root, "locked.data.json", JSON.stringify({ count: 1 }));
    const sessionId = await h.sessions().createSession(h.agentId);

    await h.opened.handle.project.updateAiAccessSettings(["board.data.json"]);
    const denied = await runTool(h, sessionId, "read_data", { file: "board.data.json" });
    expect(denied.details).toMatchObject({ path: "board.data.json", denied: true });
    expect(denied.text).toContain("Access denied");

    const disposeRule = h.opened.handle.access.register({
      match: /^locked\.data\.json$/,
      category: "locked",
      llm: { read: true, write: false },
    });
    const readOnly = await runTool(h, sessionId, "read_data", { file: "locked.data.json", path: "count" });
    expect(JSON.parse(readOnly.text).value).toBe(1);
    const blocked = await runTool(h, sessionId, "mutate_data", { file: "locked.data.json", name: "addTodo", args: { title: "t" } });
    expect(blocked.details).toMatchObject({ path: "locked.data.json", denied: true });
    disposeRule();
    const afterRule = await runTool(h, sessionId, "read_data", { file: "locked.data.json", path: "count" });
    expect(JSON.parse(afterRule.text).value).toBe(1);
  });

  it("shares the project write mutex with the project write facade, keyed by the project-relative path", async () => {
    harness = await openHarness({ plugins: [dataPlugin], profile: PROFILE });
    const h = harness;
    const data = dataOf(h);
    const project = h.opened.handle.project;
    const order: string[] = [];

    const hold = project.fileWriteMutex.run("nested/board.data.json", async () => {
      order.push("facade-start");
      await sleep(20);
      order.push("facade-end");
    });
    await sleep(5);
    await data.rawSet("./nested/board.data.json", "score", 42);
    order.push("data-write");
    await hold;

    expect(order).toEqual(["facade-start", "facade-end", "data-write"]);
    await project.writeFile("nested/board.data.json", JSON.stringify({ score: 1 }));
    expect(await data.read("nested/board.data.json", { path: "score" })).toMatchObject({ value: 1 });
    const event = await data.rawDelete("nested/board.data.json", "score");
    expect(JSON.parse(await readFile(h.opened.root, "nested/board.data.json"))).toEqual({});
    expect(event.version).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rawSet and rawDelete through the service emit sdk-origin change events", async () => {
    harness = await openHarness({ plugins: [dataPlugin], profile: PROFILE });
    const data = dataOf(harness);
    const changes: DataChangeEvent[] = [];
    const off = data.onChange((event) => changes.push(event));

    const first = await data.rawSet("game.data.json", "score", 42);
    await data.rawDelete("game.data.json", "score");

    expect(changes[0]).toEqual({ file: "game.data.json", version: first.version, origin: "sdk" });
    expect(changes[1]).toMatchObject({ file: "game.data.json", origin: "sdk" });
    expect(changes[1].version).not.toBe(first.version);
    off();
    await data.rawSet("game.data.json", "score", 1);
    expect(changes).toHaveLength(2);
  });
});
