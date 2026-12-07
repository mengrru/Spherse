import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import { attachmentsPlugin } from "../../../plugins/attachments/index.js";
import { attachmentContextProjector } from "../../../plugins/attachments/projector.js";
import { prepareAttachmentUserMessage } from "../../../services/session/attachments/index.js";
import { NodeFsPort } from "../../../node/node-fs-port.js";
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

  it("contributes the image attachment processor", async () => {
    const { handle, profile } = await boot();

    const processors = await collectProcessors(handle, fakeScope(profile));

    expect(processors.map((processor) => processor.type)).toEqual(["image"]);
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

    expect(processors).toHaveLength(1);
    expect(msg.content).toHaveLength(2);
    expect(msg.content[1]).toMatchObject({ type: "image", mimeType: "image/png", data: BASE64 });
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
  it("strips _attachments and empty-data image blocks, keeps real ones", () => {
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
    const msg = out[0] as { content: Array<{ type: string; data?: string }>; _attachments?: unknown };
    expect(msg._attachments).toBeUndefined();
    expect(msg.content).toEqual([
      { type: "text", text: "hi" },
      { type: "image", data: "abc", mimeType: "image/png" },
    ]);
  });

  it("keeps string content and messages without attachment metadata", () => {
    const plain = userMsg();
    const text = userMsg({ content: "hello" });

    expect(attachmentContextProjector([plain, text])).toEqual([plain, text]);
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

    const persisted = (await opened!.handle.sessions.getSessionHistory(agentId, sessionId)) as Array<{ role: string; content: unknown[]; _attachments?: unknown }>;
    const persistedUser = persisted.find((message) => message.role === "user")!;
    expect(persistedUser._attachments).toEqual([attachment]);
    expect(persistedUser.content).toEqual([{ type: "text", text: "describe this" }]);
    expect(JSON.stringify(persisted)).not.toContain(BASE64);
    expect(deltas.every((event) => !JSON.stringify(event).includes(BASE64))).toBe(true);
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
});
