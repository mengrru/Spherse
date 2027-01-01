import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import { attachmentsPlugin } from "../../../plugins/attachments/index.js";
import { attachmentContextProjector } from "../../../plugins/attachments/projector.js";
import { generateDigest } from "../../../plugins/compaction/compaction.js";
import { MAX_ATTACHMENT_BYTES } from "../../../services/project/attachments.js";
import { prepareAttachmentUserMessage } from "../../../services/session/attachments/index.js";
import { NodeFsPort } from "@spherse/storage/node";
import { closeProject, openTempProject, type OpenedProject } from "../../helpers.js";
import { createTestAgent, stubModels, type ModelStubs } from "../../host/sessions-helpers.js";
import { collectProcessors, collectProjectors, fakeScope } from "../helpers.js";

const PROFILE = `---
name: Seer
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

  it("processes image attachments from inside .spherse/attachments through the contributed processor", async () => {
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
    expect(msg.content).toHaveLength(2);
    expect(msg.content[1]).toMatchObject({ type: "image", mimeType: "image/png", data: BASE64 });
  });

  it("validates file attachments inside .spherse/attachments and hardens image processor against oversized or spoofed files", async () => {
    const { root, profile } = await boot();
    fs.mkdirSync(path.join(root, ".spherse", "attachments"), { recursive: true });
    fs.writeFileSync(path.join(root, ".spherse", "attachments", "report.pdf"), "%PDF-1.7");
    fs.writeFileSync(path.join(root, ".spherse", "attachments", "fake.png"), "not-a-png");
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
        [{ type: "image", path: ".spherse/attachments/fake.png", mimeType: "image/png" }],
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
});

describe("SessionRunner with attachmentsPlugin", () => {
  let opened: OpenedProject | undefined;
  let stubs: ModelStubs;
  let agentId: string;

  beforeEach(async () => {
    opened = await openTempProject({
      existing: true,
      runConfig: { defaultModel: "openai/gpt-4o" },
      plugins: [attachmentsPlugin],
    });
    stubs = stubModels(opened);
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

  it("sends a real image block to the LLM for the current turn and never persists base64", async () => {
    const stream = stubs.scripted([reply]);
    const { sessionId, deltas } = await send();

    const wireUser = stream.calls()[0].messages.find((message) => (message as { role?: string }).role === "user") as {
      content: Array<Record<string, unknown>>;
    };
    expect(wireUser).not.toHaveProperty("_attachments");
    expect(wireUser.content.some((block) => block.type === "image" && block.data === BASE64 && block.mimeType === "image/png")).toBe(true);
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

  it("exposes attachment path in subsequent turns without resending base64 pixels", async () => {
    const stream = stubs.scripted([reply, reply]);
    const { sessionId } = await send();

    await opened!.handle.sessions.sendMessage(sessionId, "turn it into watercolor", [], () => {});

    const secondCallUsers = stream
      .calls()[1]
      .messages.filter((message) => (message as { role?: string }).role === "user") as Array<{
      content: Array<Record<string, unknown>>;
    }>;
    expect(secondCallUsers).toHaveLength(2);
    expect(secondCallUsers[0].content.some((block) => block.type === "image")).toBe(false);
    expect(
      secondCallUsers[0].content.some(
        (block) => block.type === "text" && block.text === `[Attached image: ${attachment.path}]`,
      ),
    ).toBe(true);
  });

  it("re-hydrates attachment image blocks on retryLastTurn and strips them again afterward", async () => {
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
    const retryDeltas: AgentEvent[] = [];
    await opened!.handle.sessions.retryLastTurn(sessionId, (event) => {
      retryDeltas.push(event as AgentEvent);
    });

    const retryUser = stream
      .calls()[1]
      .messages.find((message) => (message as { role?: string }).role === "user") as {
      content: Array<Record<string, unknown>>;
    };
    expect(retryUser.content.some((block) => block.type === "image" && block.data === BASE64)).toBe(true);
    expect(
      retryUser.content.some(
        (block) => block.type === "text" && block.text === `[Attached image: ${attachment.path}]`,
      ),
    ).toBe(true);
    expect(retryDeltas.every((event) => !JSON.stringify(event).includes(BASE64))).toBe(true);

    const turnContext = opened!.handle.sessions.getTurnContext(sessionId).messages;
    expect(JSON.stringify(turnContext)).not.toContain(BASE64);
  });

  it("skips missing attachment files gracefully during retryLastTurn without failing", async () => {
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

    await opened!.handle.sessions.retryLastTurn(sessionId, () => {});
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
});
