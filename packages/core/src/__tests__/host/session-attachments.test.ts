import path from "node:path";
import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Component, Context as Ctx } from "../../cordis.js";
import { createImageAttachmentProcessor } from "../../services/session/attachments/image-processor.js";
import { closeProject, openTempProject, type OpenedProject } from "../helpers.js";
import { createTestAgent, stubModels, type ModelStubs, type ScriptedStream } from "./sessions-helpers.js";

const attachmentsPlugin: Component = {
  name: "test-attachments",
  apply(ctx: Ctx) {
    ctx.on("agent/attachment-processors", (_scope, list) => {
      list.push(createImageAttachmentProcessor());
    });
  },
};

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89,
]);
const BASE64 = PNG_BYTES.toString("base64");
const attachment = { type: "image", path: ".spherse/attachments/photo.png", mimeType: "image/png" };
const reply = {
  role: "assistant",
  content: [{ type: "text", text: "I see it." }],
  stopReason: "stop",
  timestamp: 1,
} as unknown as AssistantMessage;

describe("SessionRunner attachment handling", () => {
  let opened: OpenedProject;
  let stubs: ModelStubs;
  let agentId: string;

  beforeEach(async () => {
    opened = await openTempProject({
      existing: true,
      runConfig: { defaultModel: "openai/gpt-4o" },
      plugins: [attachmentsPlugin],
    });
    stubs = stubModels(opened);
    agentId = (await createTestAgent(opened)).id;
    fs.mkdirSync(path.join(opened.root, ".spherse", "attachments"), { recursive: true });
    fs.writeFileSync(path.join(opened.root, ".spherse", "attachments", "photo.png"), PNG_BYTES);
  });

  afterEach(async () => {
    stubs.restore();
    await closeProject(opened);
  });

  const send = async (stream: ScriptedStream) => {
    const deltas: AgentEvent[] = [];
    const sessionId = await opened.handle.sessions.createSession(agentId);
    await opened.handle.sessions.sendMessage(sessionId, "describe this", [attachment], (event) => {
      deltas.push(event as AgentEvent);
    });
    return { sessionId, deltas, stream };
  };

  it("sends a real image block to the LLM for the current turn", async () => {
    const { stream } = await send(stubs.scripted([reply]));

    const wireUser = stream.calls()[0].messages.find((message) => (message as { role?: string }).role === "user") as {
      content: Array<Record<string, unknown>>;
    };
    expect(wireUser.content.some((block) => block.type === "image" && block.data === BASE64 && block.mimeType === "image/png")).toBe(true);
    expect(wireUser.content.find((block) => block.type === "text")).toMatchObject({ text: "describe this" });
  });

  it("persists the stripped user message and never lets base64 reach onEvent or the event log", async () => {
    const { sessionId, deltas } = await send(stubs.scripted([reply]));

    const persisted = (await opened.handle.sessions.getSessionHistory(agentId, sessionId)) as Array<{
      role: string;
      content: unknown[];
      _attachments?: unknown;
    }>;
    const persistedUser = persisted.find((message) => message.role === "user")!;
    expect(persistedUser._attachments).toEqual([attachment]);
    expect(persistedUser.content).toEqual([{ type: "text", text: "describe this" }]);
    expect(JSON.stringify(persisted)).not.toContain(BASE64);
    expect(JSON.stringify(await opened.handle.agents.get(agentId)!.sessions.readEvents(sessionId))).not.toContain(BASE64);

    const userMsgEnd = deltas.find(
      (event): event is Extract<AgentEvent, { type: "message_end" }> =>
        event.type === "message_end" && event.message.role === "user",
    );
    expect(userMsgEnd).toBeDefined();
    expect(JSON.stringify(userMsgEnd)).not.toContain(BASE64);
    expect((userMsgEnd!.message as { _attachments?: unknown })._attachments).toEqual([attachment]);
    for (const event of deltas) {
      expect(JSON.stringify(event)).not.toContain(BASE64);
    }
    expect(deltas.at(-1)?.type).toBe("agent_end");

    const live = opened.handle.sessions.getTurnContext(sessionId).messages;
    const lastUser = [...live]
      .reverse()
      .find((message) => (message as { role?: string }).role === "user") as {
      content: unknown[];
      _attachments?: unknown;
    };
    expect(lastUser._attachments).toEqual([attachment]);
    expect(lastUser.content.every((block) => (block as { type: string }).type === "text")).toBe(true);
  });

  it("rejects a turn whose attachment points outside .spherse/attachments", async () => {
    const sessionId = await opened.handle.sessions.createSession(agentId);

    await expect(
      opened.handle.sessions.sendMessage(
        sessionId,
        "hi",
        [{ type: "image", path: "../outside.png", mimeType: "image/png" }],
        () => {},
      ),
    ).rejects.toThrow(/Path traversal denied/);

    expect(await opened.handle.sessions.getSessionLastSeq(agentId, sessionId)).toBe(-1);
  });
});
