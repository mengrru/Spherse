import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import { attachmentsPlugin } from "../../../plugins/attachments/index.js";
import { attachmentContextProjector } from "../../../plugins/attachments/projector.js";
import { generateDigest } from "../../../plugins/compaction/compaction.js";
import { fsPlugin } from "../../../plugins/fs/index.js";
import { MAX_ATTACHMENT_BYTES } from "../../../services/project/attachments.js";
import { prepareAttachmentUserMessage } from "../../../services/session/attachments/index.js";
import { NodeFsPort } from "@spherse/storage/node";
import { closeProject, openTempProject, type OpenedProject } from "../../helpers.js";
import { createTestAgent, stubModels, type ModelStubs } from "../../host/sessions-helpers.js";
import { collectProcessors, collectProjectors, fakeScope } from "../helpers.js";

const PROFILE = `---
name: Seer
tools:
  - read_file
---

You see images.`;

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

function userMsg(extra: Record<string, unknown> = {}): AgentMessage {
  return { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1, ...extra } as never;
}

describe("attachmentsPlugin contributions", () => {
  let opened: OpenedProject | undefined;

  afterEach(async () => {
    if (opened) await closeProject(opened);
    opened = undefined;
  });

  const boot = async () => {
    opened = await openTempProject({ existing: true, plugins: [attachmentsPlugin] });
    const profile = await opened.handle.agents.create("seer", PROFILE);
    return { handle: opened.handle, root: opened.root, profile };
  };

  it("contributes image and file attachment processors", async () => {
    const { handle, profile } = await boot();

    const processors = await collectProcessors(handle, fakeScope(profile));

    expect(processors.map((processor) => processor.type)).toEqual(["image", "file"]);
  });

  it("contributes exactly one default-priority context projector", async () => {
    const { handle, profile } = await boot();

    const projectors = await collectProjectors(handle, fakeScope(profile));

    expect(projectors).toHaveLength(1);
    expect(projectors[0].priority).toBeUndefined();
    expect(projectors[0].value).toBe(attachmentContextProjector);
  });

  it("validates image attachments from inside .spherse/attachments without inlining base64 (two-round)", async () => {
    const { root, profile } = await boot();
    fs.mkdirSync(path.join(root, ".spherse", "attachments"), { recursive: true });
    fs.writeFileSync(path.join(root, ".spherse", "attachments", "a.png"), PNG_BYTES);

    const processors = await collectProcessors(opened!.handle, fakeScope(profile));
    const msg = await prepareAttachmentUserMessage(
      "look",
      [{ type: "image", path: ".spherse/attachments/a.png", mimeType: "image/png" }],
      root,
      new NodeFsPort(root),
      processors,
    );

    expect(processors).toHaveLength(2);
    expect(msg.content).toEqual([{ type: "text", text: "look" }]);
    expect(msg._attachments).toEqual([
      { type: "image", path: ".spherse/attachments/a.png", mimeType: "image/png" },
    ]);
  });

  it("validates file and image attachments inside .spherse/attachments and rejects invalid extensions or sizes", async () => {
    const { root, profile } = await boot();
    fs.mkdirSync(path.join(root, ".spherse", "attachments"), { recursive: true });
    fs.writeFileSync(path.join(root, ".spherse", "attachments", "report.pdf"), "%PDF-1.7");
    fs.writeFileSync(path.join(root, ".spherse", "attachments", "huge.png"), Buffer.alloc(MAX_ATTACHMENT_BYTES + 1, 0));
    fs.mkdirSync(path.join(root, ".spherse", "attachments", "dir"), { recursive: true });

    const processors = await collectProcessors(opened!.handle, fakeScope(profile));
    const fsPort = new NodeFsPort(root);

    const fileMsg = await prepareAttachmentUserMessage(
      "",
      [{ type: "file", path: ".spherse/attachments/report.pdf", mimeType: "application/pdf", name: "report.pdf", size: 8 }],
      root,
      fsPort,
      processors,
    );
    expect(fileMsg.content).toEqual([]);
    expect(fileMsg._attachments).toHaveLength(1);

    await expect(
      prepareAttachmentUserMessage(
        "",
        [{ type: "file", path: ".spherse/attachments/dir", mimeType: "application/octet-stream" }],
        root,
        fsPort,
        processors,
      ),
    ).rejects.toThrow(/Attachment file not found/);

    await expect(
      prepareAttachmentUserMessage(
        "",
        [{ type: "file", path: "../outside.pdf", mimeType: "application/pdf" }],
        root,
        fsPort,
        processors,
      ),
    ).rejects.toThrow(/Path traversal denied/);

    await expect(
      prepareAttachmentUserMessage(
        "look",
        [{ type: "image", path: ".spherse/attachments/report.pdf", mimeType: "image/png" }],
        root,
        fsPort,
        processors,
      ),
    ).rejects.toThrow(/not a supported image/i);

    await expect(
      prepareAttachmentUserMessage(
        "look",
        [{ type: "image", path: ".spherse/attachments/huge.png", mimeType: "image/png" }],
        root,
        fsPort,
        processors,
      ),
    ).rejects.toThrow(/Attachment image size is invalid/);
  });

  it("rejects attachment types no plugin provides", async () => {
    const { root, profile } = await boot();
    const processors = await collectProcessors(opened!.handle, fakeScope(profile));

    await expect(
      prepareAttachmentUserMessage(
        "x",
        [{ type: "pdf", path: "a.pdf", mimeType: "application/pdf" }],
        root,
        new NodeFsPort(root),
        processors,
      ),
    ).rejects.toThrow(/Unsupported attachment type: pdf/);
  });

  it("without the plugin no processor or projector is contributed and attachment metadata stays on the message", async () => {
    opened = await openTempProject({ existing: true, plugins: [] });
    const profile = await opened.handle.agents.create("seer", PROFILE);

    expect(await collectProcessors(opened.handle, fakeScope(profile))).toEqual([]);
    expect(await collectProjectors(opened.handle, fakeScope(profile))).toEqual([]);

    const withMeta = userMsg({ _attachments: [attachment] });
    expect(withMeta).toHaveProperty("_attachments");
  });
});

describe("attachment context projector", () => {
  it("strips _attachments and empty-data image blocks, keeps real ones, and appends attachment path note", () => {
    const input: AgentMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "hi" },
          { type: "image", data: "", mimeType: "image/png" },
          { type: "image", data: "abc", mimeType: "image/png" },
        ],
        _attachments: [attachment],
        timestamp: 1,
      } as never,
      { role: "custom", content: "should be dropped by role filter downstream" } as never,
    ];

    const out = attachmentContextProjector(input);

    expect(out).toHaveLength(1);
    const msg = out[0] as { content: Array<{ type: string; data?: string; text?: string }>; _attachments?: unknown };
    expect(msg._attachments).toBeUndefined();
    expect(msg.content).toEqual([
      { type: "text", text: "hi" },
      { type: "image", data: "abc", mimeType: "image/png" },
      { type: "text", text: `[Attached image: ${attachment.path}]` },
    ]);
  });

  it("injects attachment path note for string user content and is idempotent without mutating input", () => {
    const original = userMsg({ content: "edit this", _attachments: [attachment] });
    const projectedOnce = attachmentContextProjector([original]);
    expect(projectedOnce[0]).toMatchObject({
      content: [
        { type: "text", text: "edit this" },
        { type: "text", text: `[Attached image: ${attachment.path}]` },
      ],
    });
    expect((original as { content: unknown }).content).toBe("edit this");

    const projectedTwice = attachmentContextProjector([
      { ...(projectedOnce[0] as Record<string, unknown>), _attachments: [attachment] } as never,
    ]);
    expect((projectedTwice[0] as { content: unknown[] }).content).toHaveLength(2);
  });

  it("keeps string content and messages without attachment metadata", () => {
    const plain = userMsg();
    const text = userMsg({ content: "hello" });

    expect(attachmentContextProjector([plain, text])).toEqual([plain, text]);
  });

  it("formats file attachments with sanitized name and size, handles attachment-only messages, and preserves summary in compaction digest", () => {
    const fileAtt = {
      type: "file",
      path: ".spherse/attachments/1-abcdef12.pdf",
      mimeType: "application/pdf",
      name: "Q4 [final]\u202E\n.pdf",
      size: 2048,
    };
    const attachmentOnly = {
      role: "user",
      content: [],
      _attachments: [fileAtt],
      timestamp: 1,
    } as never;

    const projected = attachmentContextProjector([attachmentOnly]);
    expect(projected[0]).toMatchObject({
      content: [
        {
          type: "text",
          text: "[Attached file: .spherse/attachments/1-abcdef12.pdf (Q4 final.pdf, 2.0 KB)]",
        },
      ],
    });

    const projectedTwice = attachmentContextProjector([
      { ...(projected[0] as Record<string, unknown>), _attachments: [fileAtt] } as never,
    ]);
    expect((projectedTwice[0] as { content: unknown[] }).content).toHaveLength(1);

    const digest = generateDigest([attachmentOnly]);
    expect(digest).toContain("[Attached file: .spherse/attachments/1-abcdef12.pdf");
  });
  it("formats image dimensions and size when present and filters empty toolResult image blocks", () => {
    const imgWithMeta = {
      role: "user",
      content: [],
      _attachments: [
        {
          type: "image",
          path: ".spherse/attachments/pic.webp",
          mimeType: "image/webp",
          width: 800,
          height: 600,
          size: 4096,
        },
      ],
      timestamp: 1,
    } as never;
    const toolResult = {
      role: "toolResult",
      toolCallId: "tc1",
      toolName: "read_file",
      content: [
        { type: "text", text: "ok" },
        { type: "image", data: "", mimeType: "image/png" },
        { type: "image", data: "real", mimeType: "image/png" },
      ],
      isError: false,
      timestamp: 2,
    } as never;

    const projected = attachmentContextProjector([imgWithMeta, toolResult]);
    expect(projected[0]).toMatchObject({
      content: [{ type: "text", text: "[Attached image: .spherse/attachments/pic.webp (800x600, 4.0 KB)]" }],
    });
    expect(projected[1]).toMatchObject({
      content: [
        { type: "text", text: "ok" },
        { type: "image", data: "real", mimeType: "image/png" },
      ],
    });
  });
});

describe("SessionRunner with attachmentsPlugin", () => {
  let opened: OpenedProject | undefined;
  let stubs: ModelStubs;
  let agentId: string;

  beforeEach(async () => {
    opened = await openTempProject({
      existing: true,
      runConfig: { defaultModel: "openai/gpt-4o" },
      plugins: [attachmentsPlugin, fsPlugin],
    });
    stubs = stubModels(opened);
    stubs.resolve.mockImplementation((modelId: string) => {
      const slashIdx = modelId.indexOf("/");
      const provider = slashIdx >= 0 ? modelId.slice(0, slashIdx) : modelId;
      const id = slashIdx >= 0 ? modelId.slice(slashIdx + 1) : modelId;
      return {
        id,
        provider,
        contextWindow: 128_000,
        input: provider === "deepseek" ? ["text"] : ["text", "image"],
      } as never;
    });
    agentId = (await createTestAgent(opened, PROFILE)).id;
    fs.mkdirSync(path.join(opened.root, ".spherse", "attachments"), { recursive: true });
    fs.writeFileSync(path.join(opened.root, ".spherse", "attachments", "photo.png"), PNG_BYTES);
  });

  afterEach(async () => {
    stubs.restore();
    if (opened) await closeProject(opened);
    opened = undefined;
  });

  const send = async () => {
    const deltas: AgentEvent[] = [];
    const sessionId = await opened!.handle.sessions.createSession(agentId);
    await opened!.handle.sessions.sendMessage(sessionId, "describe this", [attachment], (event) => {
      deltas.push(event as AgentEvent);
    });
    return { sessionId, deltas };
  };

  it("uses unified two-round image attachments: user message carries path note without inlining base64", async () => {
    const stream = stubs.scripted([reply]);
    const { sessionId, deltas } = await send();

    const wireUser = stream.calls()[0].messages.find((message) => (message as { role?: string }).role === "user") as {
      content: Array<Record<string, unknown>>;
    };
    expect(wireUser).not.toHaveProperty("_attachments");
    expect(wireUser.content.some((block) => block.type === "image")).toBe(false);
    expect(wireUser.content.find((block) => block.type === "text")).toMatchObject({ text: "describe this" });
    expect(
      wireUser.content.some(
        (block) => block.type === "text" && block.text === `[Attached image: ${attachment.path}]`,
      ),
    ).toBe(true);

    const persisted = (await opened!.handle.sessions.getSessionHistory(agentId, sessionId)) as Array<{ role: string; content: unknown[]; _attachments?: unknown }>;
    const persistedUser = persisted.find((message) => message.role === "user")!;
    expect(persistedUser._attachments).toEqual([attachment]);
    expect(persistedUser.content).toEqual([{ type: "text", text: "describe this" }]);
    expect(JSON.stringify(persisted)).not.toContain(BASE64);
    expect(deltas.every((event) => !JSON.stringify(event).includes(BASE64))).toBe(true);
  });

  it("loads images on demand via read_file across steps within a turn, strips base64 from events/JSONL immediately, and degrades to text placeholder on next turn", async () => {
    fs.mkdirSync(path.join(opened!.root, "assets"), { recursive: true });
    fs.writeFileSync(path.join(opened!.root, "assets", "diagram.png"), PNG_BYTES);

    const callRead1 = {
      role: "assistant",
      content: [
        { type: "toolCall", id: "tc-img-1", name: "read_file", arguments: { path: attachment.path } },
      ],
      stopReason: "toolUse",
      timestamp: 1,
    } as unknown as AssistantMessage;
    const callRead2 = {
      role: "assistant",
      content: [
        { type: "toolCall", id: "tc-img-2", name: "read_file", arguments: { path: "assets/diagram.png" } },
      ],
      stopReason: "toolUse",
      timestamp: 2,
    } as unknown as AssistantMessage;

    const stream = stubs.scripted([callRead1, callRead2, reply, reply]);
    const deltas: AgentEvent[] = [];
    const sessionId = await opened!.handle.sessions.createSession(agentId);

    await opened!.handle.sessions.sendMessage(sessionId, "compare these two", [attachment], (event) => {
      deltas.push(event as AgentEvent);
    });

    const call2ToolResults = stream
      .calls()[1]
      .messages.filter((m) => (m as { role?: string }).role === "toolResult") as Array<{
      content: Array<{ type: string; data?: string; mimeType?: string; text?: string }>;
    }>;
    expect(call2ToolResults).toHaveLength(1);
    expect(call2ToolResults[0].content.some((b) => b.type === "image" && b.data === BASE64)).toBe(true);

    const call3ToolResults = stream
      .calls()[2]
      .messages.filter((m) => (m as { role?: string }).role === "toolResult") as Array<{
      content: Array<{ type: string; data?: string; text?: string }>;
    }>;
    expect(call3ToolResults).toHaveLength(2);
    expect(call3ToolResults.every((tr) => tr.content.some((b) => b.type === "image" && b.data === BASE64))).toBe(true);

    expect(deltas.some((e) => e.type === "tool_execution_end")).toBe(true);
    expect(deltas.some((e) => e.type === "turn_end")).toBe(true);
    for (const event of deltas) {
      expect(JSON.stringify(event)).not.toContain(BASE64);
    }

    const persisted = await opened!.handle.sessions.getSessionHistory(agentId, sessionId);
    expect(JSON.stringify(persisted)).not.toContain(BASE64);
    expect(JSON.stringify(persisted)).toContain("Image pixels omitted from history");

    const turnContext = opened!.handle.sessions.getTurnContext(sessionId).messages;
    expect(JSON.stringify(turnContext)).not.toContain(BASE64);

    await opened!.handle.sessions.sendMessage(sessionId, "follow up question", [], () => {});
    const turn2ToolResults = stream
      .calls()[3]
      .messages.filter((m) => (m as { role?: string }).role === "toolResult") as Array<{
      content: Array<{ type: string; text?: string }>;
    }>;
    expect(turn2ToolResults).toHaveLength(2);
    for (const tr of turn2ToolResults) {
      expect(tr.content.some((b) => b.type === "image")).toBe(false);
      expect(tr.content.map((b) => b.text ?? "").join("")).toContain(
        "\n[Image pixels omitted from history. Call `read_file` again if you need to inspect the image.]",
      );
    }
  });

  it("locks active model capabilities for the current turn, applies model switches on the next turn, and preserves stripped history across restore and error turns", async () => {
    const callRead1 = {
      role: "assistant",
      content: [
        { type: "toolCall", id: "tc-mid-switch", name: "read_file", arguments: { path: attachment.path } },
      ],
      stopReason: "toolUse",
      timestamp: 1,
    } as unknown as AssistantMessage;
    const callRead2 = {
      role: "assistant",
      content: [
        { type: "toolCall", id: "tc-next-turn", name: "read_file", arguments: { path: attachment.path } },
      ],
      stopReason: "toolUse",
      timestamp: 3,
    } as unknown as AssistantMessage;
    const failedAfterRead = {
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: "upstream failure after reading image",
      timestamp: 5,
    } as unknown as AssistantMessage;

    const sessionId = await opened!.handle.sessions.createSession(agentId);
    const stream = stubs.scripted([callRead1, reply, callRead2, reply, callRead1, failedAfterRead]);

    let switched = false;
    await opened!.handle.sessions.sendMessage(sessionId, "turn 1 vision", [attachment], (event) => {
      if (!switched && (event as AgentEvent).type === "tool_execution_start") {
        switched = true;
        opened!.handle.sessions.setDefaultModel("deepseek/deepseek-chat");
      }
    });

    const turn1ToolRes = stream
      .calls()[1]
      .messages.find((m) => (m as { role?: string }).role === "toolResult") as {
      content: Array<{ type: string; data?: string }>;
    };
    expect(turn1ToolRes.content.some((b) => b.type === "image" && b.data === BASE64)).toBe(true);

    await opened!.handle.sessions.sendMessage(sessionId, "turn 2 text-only", [], () => {});
    const turn2ToolResults = stream
      .calls()[3]
      .messages.filter((m) => (m as { role?: string }).role === "toolResult") as Array<{
      content: Array<{ type: string; text?: string }>;
    }>;
    const latestTurn2Res = turn2ToolResults[turn2ToolResults.length - 1];
    expect(latestTurn2Res.content.some((b) => b.type === "image")).toBe(false);
    expect(latestTurn2Res.content[0].text).toContain("does not support image input");
    expect(latestTurn2Res.content[0].text).not.toContain("image_search");

    opened!.handle.sessions.setDefaultModel("openai/gpt-4o");
    await opened!.handle.sessions.sendMessage(sessionId, "turn 3 error after image", [], () => {});
    expect(JSON.stringify(opened!.handle.sessions.getTurnContext(sessionId).messages)).not.toContain(BASE64);

    opened!.handle.sessions.releaseSession(sessionId);
    await opened!.handle.sessions.restoreSession(agentId, sessionId);
    const restored = opened!.handle.sessions.getTurnContext(sessionId).messages;
    expect(JSON.stringify(restored)).not.toContain(BASE64);
    expect(JSON.stringify(restored)).toContain("Image pixels omitted from history");
  });

  it("preserves attachment path across subsequent turns and retryLastTurn without failing if file is later removed", async () => {
    const failedReply = {
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: "temporary upstream error",
      timestamp: 2,
    } as unknown as AssistantMessage;
    const stream = stubs.scripted([failedReply, reply]);
    const sessionId = await opened!.handle.sessions.createSession(agentId);

    await opened!.handle.sessions.sendMessage(sessionId, "describe this", [attachment], () => {});
    fs.unlinkSync(path.join(opened!.root, attachment.path));

    const retryDeltas: AgentEvent[] = [];
    await opened!.handle.sessions.retryLastTurn(sessionId, (event) => {
      retryDeltas.push(event as AgentEvent);
    });
    const retryUser = stream
      .calls()[1]
      .messages.find((message) => (message as { role?: string }).role === "user") as {
      content: Array<Record<string, unknown>>;
    };
    expect(retryUser.content.some((block) => block.type === "image")).toBe(false);
    expect(
      retryUser.content.some(
        (block) => block.type === "text" && block.text === `[Attached image: ${attachment.path}]`,
      ),
    ).toBe(true);
    expect(retryDeltas.every((event) => !JSON.stringify(event).includes(BASE64))).toBe(true);
  });

  it("rejects a turn whose attachment points outside .spherse/attachments", async () => {
    const sessionId = await opened!.handle.sessions.createSession(agentId);

    await expect(
      opened!.handle.sessions.sendMessage(
        sessionId,
        "hi",
        [{ type: "image", path: "../outside.png", mimeType: "image/png" }],
        () => {},
      ),
    ).rejects.toThrow(/Path traversal denied/);

    expect(await opened!.handle.sessions.getSessionLastSeq(agentId, sessionId)).toBe(-1);
  });

  it("supports attachment-only file turns and rejects empty messages or >10 attachments before starting a turn", async () => {
    fs.writeFileSync(path.join(opened!.root, ".spherse", "attachments", "spec.pdf"), "%PDF-1.7");
    const fileAtt = {
      type: "file",
      path: ".spherse/attachments/spec.pdf",
      mimeType: "application/pdf",
      name: "spec.pdf",
      size: 8,
    };
    const stream = stubs.scripted([reply]);
    const sessionId = await opened!.handle.sessions.createSession(agentId);

    await expect(opened!.handle.sessions.sendMessage(sessionId, "   ", [], () => {})).rejects.toThrow(
      /Message content or attachments are required/,
    );
    await expect(
      opened!.handle.sessions.sendMessage(
        sessionId,
        "",
        Array.from({ length: 11 }, () => fileAtt),
        () => {},
      ),
    ).rejects.toThrow(/Too many attachments/);
    expect(await opened!.handle.sessions.getSessionLastSeq(agentId, sessionId)).toBe(-1);

    await opened!.handle.sessions.sendMessage(sessionId, "", [fileAtt], () => {});
    const wireUser = stream.calls()[0].messages.find((m) => (m as { role?: string }).role === "user") as {
      content: Array<Record<string, unknown>>;
    };
    expect(wireUser.content).toEqual([
      { type: "text", text: "[Attached file: .spherse/attachments/spec.pdf (spec.pdf, 8 B)]" },
    ]);

    const persisted = (await opened!.handle.sessions.getSessionHistory(agentId, sessionId)) as Array<{
      role: string;
      content: unknown[];
      _attachments?: unknown[];
    }>;
    const persistedUser = persisted.find((m) => m.role === "user")!;
    expect(persistedUser.content).toEqual([]);
    expect(persistedUser._attachments).toEqual([fileAtt]);
  });

  it("enables read_file vision for custom providers with supportsImageInput and hot-refreshes idle and post-turn sessions", async () => {
    stubs.resolve.mockRestore();
    const syncCustom = (overrides: { supportsImageInput?: boolean; contextWindow?: number } = {}) => {
      opened!.host.models.syncCustomProviders(
        [
          {
            id: "custom-vl",
            name: "Local VL",
            baseUrl: "http://localhost:11434/v1",
            models: ["qwen2.5-vl"],
            keyless: true,
            ...overrides,
          },
        ],
        {},
      );
    };

    syncCustom({ contextWindow: 32000 });
    opened!.handle.sessions.setDefaultModel("custom-vl/qwen2.5-vl");

    const pinnedAgentId = (
      await createTestAgent(
        opened!,
        `---
name: Pinned Vision Agent
model: custom-vl/qwen2.5-vl
tools:
  - read_file
---

You are helpful.`,
      )
    ).id;

    const sessionId = await opened!.handle.sessions.createSession(agentId);
    const pinnedSessionId = await opened!.handle.sessions.createSession(pinnedAgentId);

    const readImage = (id: string) =>
      ({
        role: "assistant",
        content: [{ type: "toolCall", id, name: "read_file", arguments: { path: attachment.path } }],
        stopReason: "toolUse",
        timestamp: 1,
      }) as unknown as AssistantMessage;

    const stream = stubs.scripted([
      readImage("tc-custom-1"),
      reply,
      readImage("tc-custom-2"),
      reply,
      readImage("tc-custom-3"),
      reply,
    ]);

    await opened!.handle.sessions.sendMessage(sessionId, "turn 1 off", [attachment], () => {});
    const turn1Res = stream
      .calls()[1]
      .messages.find((m) => (m as { role?: string }).role === "toolResult") as {
      content: Array<{ type: string; text?: string }>;
    };
    expect(turn1Res.content.some((b) => b.type === "image")).toBe(false);
    expect(turn1Res.content[0].text).toContain("does not support image input");

    syncCustom({ supportsImageInput: true, contextWindow: 64000 });
    opened!.handle.sessions.setDefaultModel("custom-vl/qwen2.5-vl");
    expect((await opened!.handle.sessions.getSessionStatus(agentId, sessionId)).contextWindowLimit).toBe(64000);
    expect((await opened!.handle.sessions.getSessionStatus(pinnedAgentId, pinnedSessionId)).contextWindowLimit).toBe(64000);

    let toggledMidTurn = false;
    let midTurnStatus: Promise<{ contextWindowLimit: number | null }> | undefined;
    await opened!.handle.sessions.sendMessage(sessionId, "turn 2 on with mid-turn toggle off", [], (event) => {
      if (!toggledMidTurn && (event as AgentEvent).type === "tool_execution_start") {
        toggledMidTurn = true;
        syncCustom({ supportsImageInput: false, contextWindow: 96000 });
        opened!.handle.sessions.setDefaultModel("custom-vl/qwen2.5-vl");
        midTurnStatus = opened!.handle.sessions.getSessionStatus(agentId, sessionId);
      }
    });
    expect((await midTurnStatus)?.contextWindowLimit).toBe(64000);

    const turn2ToolResults = stream
      .calls()[3]
      .messages.filter((m) => (m as { role?: string }).role === "toolResult") as Array<{
      content: Array<{ type: string; data?: string }>;
    }>;
    expect(turn2ToolResults[turn2ToolResults.length - 1].content.some((b) => b.type === "image" && b.data === BASE64)).toBe(true);
    expect((await opened!.handle.sessions.getSessionStatus(agentId, sessionId)).contextWindowLimit).toBe(96000);

    await opened!.handle.sessions.sendMessage(sessionId, "turn 3 off after mid-turn toggle", [], () => {});
    const turn3ToolResults = stream
      .calls()[5]
      .messages.filter((m) => (m as { role?: string }).role === "toolResult") as Array<{
      content: Array<{ type: string; text?: string }>;
    }>;
    const latestTurn3 = turn3ToolResults[turn3ToolResults.length - 1];
    expect(latestTurn3.content.some((b) => b.type === "image")).toBe(false);
    expect(latestTurn3.content[0].text).toContain("does not support image input");

    const reloadVisionObserved: boolean[] = [];
    const offReload = opened!.handle.ctx.on("agent/reload", (scope) => {
      reloadVisionObserved.push(scope.supportsImageInput());
    });
    try {
      syncCustom({ supportsImageInput: true, contextWindow: 64000 });
      await opened!.handle.agents.update(
        pinnedAgentId,
        `---
name: Pinned Vision Agent
model: custom-vl/qwen2.5-vl
tools:
  - read_file
---

Updated prompt.`,
      );
      const reloadStream = stubs.scripted([reply]);
      await opened!.handle.sessions.sendMessage(pinnedSessionId, "trigger reload", [], () => {});
      expect(reloadStream.calls()).toHaveLength(1);
      expect(reloadVisionObserved).toEqual([true]);
    } finally {
      offReload();
    }
  });
});
