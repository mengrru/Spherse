import path from "node:path";
import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { Type } from "@sinclair/typebox";
import type { Component, Context as Ctx } from "../../cordis.js";
import { createImageAttachmentProcessor } from "../../services/session/attachments/image-processor.js";
import { closeProject, openTempProject, type OpenedProject } from "../helpers.js";
import { createTestAgent, stubModels, type ModelStubs, type ScriptedStream } from "./sessions-helpers.js";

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

const attachmentsPlugin: Component = {
  name: "test-attachments",
  apply(ctx: Ctx) {
    ctx.on("agent/attachment-processors", (_scope, list) => {
      list.push(createImageAttachmentProcessor());
      list.push({
        type: "inline-image",
        preprocess: async () => [{ type: "image", data: BASE64, mimeType: "image/png" }],
      });
    });
    ctx.on("agent/tools", (_scope, list) => {
      list.push({
        name: "mcp_screenshot",
        label: "MCP Screenshot",
        description: "Returns a screenshot",
        parameters: Type.Object({}),
        execute: async () => ({
          content: [
            { type: "text", text: "Captured screenshot." },
            { type: "image", data: BASE64, mimeType: "image/png" },
          ],
          details: undefined,
        }),
      });
    });
  },
};

describe("SessionRunner attachment and media sanitization", () => {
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
    agentId = (
      await createTestAgent(
        opened,
        `---
name: Test Agent
tools:
  - mcp_screenshot
---

You are helpful.`,
      )
    ).id;
    fs.mkdirSync(path.join(opened.root, ".spherse", "attachments"), { recursive: true });
    fs.writeFileSync(path.join(opened.root, ".spherse", "attachments", "photo.png"), PNG_BYTES);
  });

  afterEach(async () => {
    stubs.restore();
    await closeProject(opened);
  });

  const send = async (
    stream: ScriptedStream,
    atts: ReadonlyArray<{ type: string; path: string; mimeType: string }> = [attachment],
  ) => {
    const deltas: AgentEvent[] = [];
    const sessionId = await opened.handle.sessions.createSession(agentId);
    await opened.handle.sessions.sendMessage(sessionId, "describe this", atts, (event) => {
      deltas.push(event as AgentEvent);
    });
    return { sessionId, deltas, stream };
  };

  it("keeps builtin image attachments two-round (no base64 inlined in UserMessage)", async () => {
    const { stream, sessionId, deltas } = await send(stubs.scripted([reply]));

    const wireUser = stream.calls()[0].messages.find((message) => (message as { role?: string }).role === "user") as {
      content: Array<Record<string, unknown>>;
    };
    expect(wireUser.content.some((block) => block.type === "image")).toBe(false);
    expect(wireUser.content.find((block) => block.type === "text")).toMatchObject({ text: "describe this" });

    const persisted = await opened.handle.sessions.getSessionHistory(agentId, sessionId);
    expect(JSON.stringify(persisted)).not.toContain(BASE64);
    for (const event of deltas) {
      expect(JSON.stringify(event)).not.toContain(BASE64);
    }
  });

  it("still supports custom inline-image AttachmentProcessor and strips base64 from persistence, events, and settled memory", async () => {
    const customAtt = { type: "inline-image", path: ".spherse/attachments/photo.png", mimeType: "image/png" };
    const { stream, sessionId, deltas } = await send(stubs.scripted([reply]), [customAtt]);

    const wireUser = stream.calls()[0].messages.find((message) => (message as { role?: string }).role === "user") as {
      content: Array<Record<string, unknown>>;
    };
    expect(wireUser.content.some((block) => block.type === "image" && block.data === BASE64)).toBe(true);

    const persisted = (await opened.handle.sessions.getSessionHistory(agentId, sessionId)) as Array<{
      role: string;
      content: unknown[];
      _attachments?: unknown;
    }>;
    expect(persisted.find((m) => m.role === "user")?._attachments).toEqual([customAtt]);
    expect(JSON.stringify(persisted)).not.toContain(BASE64);
    for (const event of deltas) {
      expect(JSON.stringify(event)).not.toContain(BASE64);
    }
    const live = opened.handle.sessions.getTurnContext(sessionId).messages;
    expect(JSON.stringify(live)).not.toContain(BASE64);
  });

  it("sanitizes arbitrary toolResult images (e.g. MCP tools) across events, persistence, and post-turn memory", async () => {
    const callTool = {
      role: "assistant",
      content: [{ type: "toolCall", id: "tc-mcp", name: "mcp_screenshot", arguments: {} }],
      stopReason: "toolUse",
      timestamp: 1,
    } as unknown as AssistantMessage;
    const stream = stubs.scripted([callTool, reply, reply]);
    const deltas: AgentEvent[] = [];
    const sessionId = await opened.handle.sessions.createSession(agentId);

    await opened.handle.sessions.sendMessage(sessionId, "take a screenshot", [], (event) => {
      deltas.push(event as AgentEvent);
    });

    const inTurnToolResult = stream
      .calls()[1]
      .messages.find((m) => (m as { role?: string }).role === "toolResult") as {
      content: Array<{ type: string; data?: string }>;
    };
    expect(inTurnToolResult.content.some((b) => b.type === "image" && b.data === BASE64)).toBe(true);

    for (const event of deltas) {
      expect(JSON.stringify(event)).not.toContain(BASE64);
    }
    const rawEvents = await opened.handle.agents.get(agentId)!.sessions.readEvents(sessionId);
    expect(JSON.stringify(rawEvents)).not.toContain(BASE64);
    expect(JSON.stringify(rawEvents)).toContain("[Image pixels omitted from history (image/png).]");

    await opened.handle.sessions.sendMessage(sessionId, "next turn", [], () => {});
    const nextTurnToolResult = stream
      .calls()[2]
      .messages.find((m) => (m as { role?: string }).role === "toolResult") as {
      content: Array<{ type: string; text?: string }>;
    };
    expect(nextTurnToolResult.content.some((b) => b.type === "image")).toBe(false);
    expect(nextTurnToolResult.content.map((b) => b.text ?? "").join("")).toContain(
      "\n[Image pixels omitted from history (image/png).]",
    );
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
