import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AssistantMessage,
  Component,
  OpenProjectHandle,
  SessionStorePort,
  StreamDecorator,
} from "@spherse/core";
import { createAgentHost } from "@spherse/core";
import { createProject } from "@spherse/core/node";
import { ChatSessionHub } from "../../chat/chat-session-hub.js";

const silentLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

const TEST_AGENT_PROFILE = `---
name: Test Agent
tools:
  - read_file
---

Test agent for contracts.`;

const STUB_PROVIDER_ID = "contract-stub";
const STUB_MODEL_ID = "canned";
const STUB_DEFAULT_MODEL = `${STUB_PROVIDER_ID}/${STUB_MODEL_ID}`;
const STUB_MODEL_REF = { provider: STUB_PROVIDER_ID, id: STUB_MODEL_ID };

function assistantMessage(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: STUB_PROVIDER_ID,
    model: STUB_MODEL_ID,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 1,
  };
}

interface StubCall {
  id: string;
  provider: string;
}

function scriptedStream() {
  const responses: AssistantMessage[] = [];
  const calls: StubCall[] = [];
  const decorator: StreamDecorator = () =>
    ((model: unknown) => {
      calls.push(model as StubCall);
      return {
        async *[Symbol.asyncIterator]() {},
        result: async () => responses.shift() ?? assistantMessage("exhausted"),
      };
    }) as never;
  return {
    decorator,
    enqueue: (message: AssistantMessage): void => {
      responses.push(message);
    },
    calls: (): StubCall[] => calls,
  };
}

function scriptedStreamPlugin(stream: ReturnType<typeof scriptedStream>): Component {
  return {
    name: "contract-scripted-stream",
    apply(ctx) {
      ctx.on("agent/stream-decorators", (_scope, list) => {
        list.push({ priority: 0, value: stream.decorator });
      });
    },
  };
}

interface ContractProject {
  handle: OpenProjectHandle;
  agentId: string;
  sessionId: string;
  store: SessionStorePort;
  stream: ReturnType<typeof scriptedStream>;
}

describe("chat hub ↔ real SessionsService contract", () => {
  let tmpDir = "";
  let host: Awaited<ReturnType<typeof createAgentHost>> | undefined;
  let project: ContractProject | undefined;

  const current = (): ContractProject => {
    if (!project) throw new Error("contract project is not open");
    return project;
  };

  const persistedLog = async (store: SessionStorePort, sessionId: string): Promise<Array<[string, number]>> =>
    (await store.readEvents(sessionId)).map((event) => [event.type, event.seq]);

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-hub-contract-"));
    const stream = scriptedStream();
    host = await createAgentHost();
    host.models.configure({
      providerKeys: { [STUB_PROVIDER_ID]: "sk-contract" },
      customProviders: [
        {
          id: STUB_PROVIDER_ID,
          name: "Contract Stub",
          baseUrl: "http://127.0.0.1:9/v1",
          models: [STUB_MODEL_ID],
          keyless: false,
        },
      ],
    });
    const handle = await createProject(host.ctx, {
      projectRoot: tmpDir,
      projectName: "Contract",
      runConfig: { defaultModel: STUB_DEFAULT_MODEL },
      plugins: (builtin) => [...builtin, scriptedStreamPlugin(stream)],
    });
    const agent = await handle.agents.create("test-agent", TEST_AGENT_PROFILE);
    const sessionId = await handle.sessions.createSession(agent.id);
    const agentStore = handle.agents.get(agent.id);
    if (!agentStore) throw new Error("agent store missing after create");
    project = { handle, agentId: agent.id, sessionId, store: agentStore.sessions, stream };
  });

  afterAll(async () => {
    await project?.handle.fiber.dispose();
    await host?.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("live session_event stream and replay stay consistent with the persisted log", async () => {
    const { handle, agentId, sessionId, store, stream } = current();
    const hub = new ChatSessionHub(silentLogger as never);
    const events: Array<Record<string, unknown>> = [];
    const attachment = hub.attach(
      handle.sessions,
      agentId,
      sessionId,
      (event) => events.push(event as Record<string, unknown>),
    );
    await attachment.ready;
    expect(events).toEqual([
      { type: "session_ready", lastSeq: -1, replay: true, running: false },
    ]);
    events.length = 0;

    stream.enqueue(assistantMessage("hello"));
    await attachment.sendMessage("hi", [], "c1");

    expect(events).toContainEqual({
      type: "session_event",
      clientId: "c1",
      event: expect.objectContaining({
        type: "user/message",
        seq: 0,
        data: expect.objectContaining({ message: expect.objectContaining({ role: "user" }) }),
      }),
    });
    expect(events).toContainEqual({
      type: "session_event",
      event: expect.objectContaining({ type: "turn/start", seq: 1 }),
    });
    expect(events).toContainEqual({
      type: "session_event",
      event: expect.objectContaining({ type: "assistant/message", seq: 2 }),
    });
    expect(events).toContainEqual({
      type: "session_event",
      event: expect.objectContaining({ type: "turn/end", seq: 3 }),
    });
    expect(await persistedLog(store, sessionId)).toEqual([
      ["user/message", 0],
      ["turn/start", 1],
      ["assistant/message", 2],
      ["turn/end", 3],
    ]);
    events.length = 0;

    stream.enqueue(assistantMessage("again"));
    await attachment.sendMessage("again", [], "c2");

    expect(events).toContainEqual({
      type: "session_event",
      clientId: "c2",
      event: expect.objectContaining({ type: "user/message", seq: 4 }),
    });
    expect(events).toContainEqual({
      type: "session_event",
      event: expect.objectContaining({ type: "assistant/message", seq: 6 }),
    });
    expect(events).toContainEqual({
      type: "session_event",
      event: expect.objectContaining({ type: "turn/end", seq: 7 }),
    });
    expect(await persistedLog(store, sessionId)).toEqual([
      ["user/message", 0],
      ["turn/start", 1],
      ["assistant/message", 2],
      ["turn/end", 3],
      ["user/message", 4],
      ["turn/start", 5],
      ["assistant/message", 6],
      ["turn/end", 7],
    ]);
    expect((await store.readEvents(sessionId))[6]).toMatchObject({
      type: "assistant/message",
      seq: 6,
      data: {
        message: {
          role: "assistant",
          content: [{ type: "text", text: "again" }],
          stopReason: "stop",
        },
      },
    });
    expect(stream.calls()).toMatchObject([STUB_MODEL_REF, STUB_MODEL_REF]);
    events.length = 0;

    const replayEvents: Array<Record<string, unknown>> = [];
    const replayAttachment = hub.attach(
      handle.sessions,
      agentId,
      sessionId,
      (event) => replayEvents.push(event as Record<string, unknown>),
      { since: 5 },
    );
    await replayAttachment.ready;

    expect(replayEvents[0]).toEqual({
      type: "session_ready",
      lastSeq: 7,
      replay: true,
      running: false,
    });
    const expected = (await store.readEvents(sessionId)).filter((event) => event.seq > 5);
    const replayBatches = replayEvents.filter((event) => event.type === "replay_events");
    expect(replayBatches.flatMap((batch) => batch.events as unknown[])).toEqual(expected);
    expect(replayEvents.at(-1)).toEqual({ type: "replay_done" });

    replayAttachment.close();
    attachment.close();
  });

  it("releases the real runner only after the last attachment closes", async () => {
    const { handle, agentId, sessionId } = current();
    const hub = new ChatSessionHub(silentLogger as never);
    await handle.sessions.restoreSession(agentId, sessionId);
    expect(handle.sessions.hasActiveSession(sessionId)).toBe(true);

    const first = hub.attach(handle.sessions, agentId, sessionId, () => {});
    const second = hub.attach(handle.sessions, agentId, sessionId, () => {});
    await first.ready;
    await second.ready;

    first.close();
    expect(handle.sessions.hasActiveSession(sessionId)).toBe(true);

    second.close();
    expect(handle.sessions.hasActiveSession(sessionId)).toBe(false);
  });

  it("sends an attachment-only file turn through ChatSessionHub into real SessionsService and persists _attachments", async () => {
    const { handle, agentId, store, stream } = current();
    const saved = await handle.project.saveAttachment(
      new TextEncoder().encode("%PDF-1.7 contract"),
      "application/octet-stream",
      { kind: "file", filename: "contract.pdf" },
    );
    expect(saved.type).toBe("file");

    const fileSessionId = await handle.sessions.createSession(agentId);
    const hub = new ChatSessionHub(silentLogger as never);
    const attachment = hub.attach(handle.sessions, agentId, fileSessionId, () => {});
    await attachment.ready;

    stream.enqueue(assistantMessage("received file"));
    const fileAtt = {
      type: "file" as const,
      path: saved.path,
      mimeType: saved.mimeType,
      name: saved.type === "file" ? saved.name : "contract.pdf",
      size: saved.bytes,
    };
    await attachment.sendMessage("", [fileAtt], "c-file-only");

    const events = await store.readEvents(fileSessionId);
    const userEvent = events.find((e) => e.type === "user/message") as
      | { data: { message: { content: unknown[]; _attachments?: unknown[] } } }
      | undefined;
    expect(userEvent?.data.message.content).toEqual([]);
    expect(userEvent?.data.message._attachments).toEqual([fileAtt]);

    attachment.close();
  });
});
