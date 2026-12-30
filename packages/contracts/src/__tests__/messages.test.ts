import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type {
  AgentMessage,
  AssistantMessage,
  Message,
  ToolResultMessage,
  UserMessage,
} from "@spherse/core";
import {
  parseChatServerEvent,
  parseChatSessionEvent,
  parseContract,
  schemas,
  type AgentMessageContract,
  type AssistantMessageContract,
  type SystemMessageContract,
  type ToolResultMessageContract,
  type UserMessageContract,
} from "../index.js";

type AssertAssignable<To, _From extends To> = true;
type CoreSystemMessage = Extract<Message, { role: "system" }>;

const _userAssignable: AssertAssignable<UserMessageContract, UserMessage> = true;
const _assistantAssignable: AssertAssignable<AssistantMessageContract, AssistantMessage> = true;
const _toolResultAssignable: AssertAssignable<ToolResultMessageContract, ToolResultMessage> = true;
const _systemAssignable: AssertAssignable<SystemMessageContract, CoreSystemMessage> = true;
const _agentAssignable: AssertAssignable<AgentMessageContract, AgentMessage> = true;

describe("message skeleton contracts", () => {
  it("preserves provider and runtime extension fields across parseContract and chat event parsers", () => {
    expect([
      _userAssignable,
      _assistantAssignable,
      _toolResultAssignable,
      _systemAssignable,
      _agentAssignable,
    ]).toEqual([true, true, true, true, true]);

    const userWithAttachments = {
      role: "user" as const,
      content: [
        { type: "text" as const, text: "see image" },
        { type: "image" as const, data: "AQID", mimeType: "image/png" },
      ],
      timestamp: 100,
      _attachments: [{ path: ".spherse/attachments/a.png", mimeType: "image/png", width: 64, height: 64 }],
    };

    const assistantWithExtensions = {
      role: "assistant" as const,
      content: [
        { type: "thinking" as const, thinking: "plan", thinkingSignature: "sig-1", redacted: false },
        { type: "text" as const, text: "done", textSignature: "tsig" },
        {
          type: "toolCall" as const,
          id: "tc1",
          name: "read_file",
          arguments: { path: "README.md" },
          thoughtSignature: "th-1",
        },
      ],
      api: "anthropic-messages",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      stopReason: "toolUse",
      usage: {
        input: 10,
        output: 20,
        cacheRead: 5,
        cacheWrite: 0,
        totalTokens: 35,
        cost: { input: 0.01, output: 0.02, cacheRead: 0.001, cacheWrite: 0, total: 0.031 },
      },
      timestamp: 101,
      durationMs: 420,
    };

    const toolResultWithExtensions = {
      role: "toolResult" as const,
      toolCallId: "tc1",
      toolName: "read_file",
      content: [{ type: "text" as const, text: "ok" }],
      details: { cardType: "html", html: "<p>hi</p>" },
      isError: false,
      nestedCalls: { calls: [], complete: true },
      timestamp: 102,
    };

    const systemWithSections = {
      role: "system" as const,
      content: "base prompt",
      sections: { memory: "remembered" },
      toolsAdded: [{ name: "read_file" }],
      timestamp: 99,
    };

    expect(parseContract(schemas.userMessage, userWithAttachments)).toEqual(userWithAttachments);
    expect(parseContract(schemas.assistantMessage, assistantWithExtensions)).toEqual(assistantWithExtensions);
    expect(parseContract(schemas.toolResultMessage, toolResultWithExtensions)).toEqual(toolResultWithExtensions);
    expect(parseContract(schemas.systemMessage, systemWithSections)).toEqual(systemWithSections);

    const parsedPage = parseContract(schemas.sessionMessagesPageResponse, {
      entries: [
        { id: 1, message: userWithAttachments },
        { id: 2, message: assistantWithExtensions },
        { id: 3, message: toolResultWithExtensions },
      ],
      hasMore: false,
      oldestId: 1,
    });
    expect(parsedPage.entries[0].message).toEqual(userWithAttachments);
    expect(parsedPage.entries[1].message).toEqual(assistantWithExtensions);
    expect(parsedPage.entries[2].message).toEqual(toolResultWithExtensions);

    const parsedSessionEvent = parseChatSessionEvent({
      type: "assistant/message",
      seq: 2,
      time: 101,
      data: { message: assistantWithExtensions },
    });
    expect(parsedSessionEvent).toEqual({
      type: "assistant/message",
      seq: 2,
      time: 101,
      data: { message: assistantWithExtensions },
    });

    const parsedServerEvent = parseChatServerEvent({
      type: "session_event",
      event: {
        type: "user/message",
        seq: 1,
        time: 100,
        data: { message: userWithAttachments },
      },
    });
    expect(parsedServerEvent).toMatchObject({
      type: "session_event",
      event: { data: { message: userWithAttachments } },
    });

    const parsedSnapshot = parseContract(schemas.turnContextSnapshot, {
      sessionId: "s1",
      capturedAt: "2026-12-26T00:00:00.000Z",
      systemPrompt: "base prompt",
      messages: [systemWithSections, userWithAttachments, assistantWithExtensions],
      tools: [],
    });
    expect(parsedSnapshot.messages).toEqual([systemWithSections, userWithAttachments, assistantWithExtensions]);
  });

  it("accepts legacy migrated message roles while rejecting malformed or unknown messages", () => {
    for (const role of ["bashExecution", "custom", "branchSummary", "compactionSummary"] as const) {
      const legacy = { role, summary: "legacy payload", timestamp: 1 };
      expect(parseContract(schemas.agentMessage, legacy)).toEqual(legacy);
    }

    expect(() => parseContract(schemas.agentMessage, {})).toThrow(/Invalid payload/);
    expect(() => parseContract(schemas.agentMessage, { role: "unknown", content: "x" })).toThrow(/Invalid payload/);
    expect(() => parseContract(schemas.agentMessage, { role: "user" })).toThrow(/Invalid payload/);
    expect(() => parseContract(schemas.agentMessage, { role: "assistant", content: "not-an-array" })).toThrow(
      /Invalid payload/,
    );
    expect(() =>
      parseContract(schemas.agentMessage, {
        role: "assistant",
        content: [{ type: "bogus", value: 1 }],
      }),
    ).toThrow(/Invalid payload/);
    expect(() =>
      parseContract(schemas.agentMessage, {
        role: "toolResult",
        toolCallId: "tc1",
        content: [],
      }),
    ).toThrow(/Invalid payload/);
    expect(() =>
      parseChatSessionEvent({
        type: "assistant/message",
        seq: 1,
        time: 1,
        data: { message: { role: "user", content: "wrong role" } },
      }),
    ).toThrow(/Invalid payload/);
    expect(() =>
      parseChatSessionEvent({
        type: "user/message",
        seq: 1,
        time: 1,
        data: { message: { role: "user" } },
      }),
    ).toThrow(/Invalid payload/);
    expect(() =>
      parseChatSessionEvent({
        type: "tool/result",
        seq: 1,
        time: 1,
        data: { message: { role: "toolResult", toolCallId: "tc1", content: [] } },
      }),
    ).toThrow(/Invalid payload/);
    expect(() =>
      parseContract(schemas.assistantMessage, {
        role: "assistant",
        content: [{ type: "toolCall", id: "tc1", name: "read_file", arguments: [1, 2] }],
      }),
    ).toThrow(/Invalid payload/);
  });

  it("preserves extension fields when serialized through Fastify response schemas", async () => {
    const app = Fastify();
    const payload = {
      entries: [
        {
          id: 1,
          message: {
            role: "user",
            content: "hi",
            timestamp: 1,
            _attachments: [{ path: ".spherse/attachments/a.png", mimeType: "image/png" }],
          },
        },
        {
          id: 2,
          message: {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "t", thinkingSignature: "sig" },
              {
                type: "toolCall",
                id: "tc1",
                name: "read_file",
                arguments: { path: "a.md" },
                thoughtSignature: "th-1",
              },
            ],
            usage: { totalTokens: 10, cost: { total: 0.01 } },
          },
        },
        {
          id: 3,
          message: {
            role: "toolResult",
            toolCallId: "tc1",
            toolName: "read_file",
            content: [{ type: "text", text: "ok" }],
            details: { cardType: "html", html: "<p>x</p>" },
            nestedCalls: { calls: [], complete: true },
            durationMs: 12,
          },
        },
        {
          id: 4,
          message: {
            role: "custom",
            summary: "legacy",
            timestamp: 4,
          },
        },
      ],
      hasMore: false,
      oldestId: 1,
    };
    const snapshot = {
      sessionId: "s1",
      capturedAt: "2026-12-26T00:00:00.000Z",
      systemPrompt: "sys",
      messages: [
        { role: "system", content: "sys", sections: { memory: "m" }, toolsAdded: [{ name: "t" }] },
        payload.entries[0].message,
      ],
      tools: [],
    };

    app.get(
      "/messages",
      { schema: { response: { 200: schemas.sessionMessagesPageResponse } } },
      async () => payload,
    );
    app.get(
      "/snapshot",
      { schema: { response: { 200: schemas.turnContextSnapshot } } },
      async () => snapshot,
    );

    const res = await app.inject({ method: "GET", url: "/messages" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(payload);

    const snapRes = await app.inject({ method: "GET", url: "/snapshot" });
    expect(snapRes.statusCode).toBe(200);
    expect(snapRes.json()).toEqual(snapshot);
    await app.close();
  });
});
