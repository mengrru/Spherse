import { describe, expect, it, vi } from "vitest";
import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { UserMessage } from "@earendil-works/pi-ai";
import {
  prepareAttachmentUserMessage,
  sanitizeAttachmentEvent,
  stripUserAttachments,
  type Attachment,
} from "../../../../services/session/attachments/index.js";
import { createAttachmentSanitizer } from "../../../../services/session/attachments/sanitizer.js";
import { NodeFsPort } from "../../../../node/node-fs-port.js";

const image: Attachment = { type: "image", path: ".spherse/attachments/photo.png", mimeType: "image/png" };

const fullUser = (): UserMessage => ({
  role: "user",
  content: [
    { type: "text", text: "describe this" },
    { type: "image", data: "AAAA", mimeType: "image/png" },
  ],
  timestamp: 1,
});

describe("prepareAttachmentUserMessage / stripUserAttachments", () => {
  it("prepares text plus processed blocks and strips back to text with _attachments", async () => {
    const preprocess = vi.fn(async () => [{ type: "image" as const, data: "AAAA", mimeType: "image/png" }]);
    const user = await prepareAttachmentUserMessage("describe this", [image], "/proj", new NodeFsPort("/"), [
      { type: "image", preprocess },
    ]);

    expect(preprocess).toHaveBeenCalledWith({
      projectRoot: "/proj",
      fsPort: expect.any(NodeFsPort),
      attachment: image,
    });
    expect(user.content).toEqual([
      { type: "text", text: "describe this" },
      { type: "image", data: "AAAA", mimeType: "image/png" },
    ]);

    const stripped = stripUserAttachments(user, [image]);
    expect(stripped.content).toEqual([{ type: "text", text: "describe this" }]);
    expect(stripped._attachments).toEqual([image]);
    expect(stripped.timestamp).toBe(user.timestamp);
  });

  it("rejects attachment types nobody processes", async () => {
    await expect(
      prepareAttachmentUserMessage("hi", [{ type: "pdf", path: "x", mimeType: "application/pdf" }], "/proj", new NodeFsPort("/"), []),
    ).rejects.toThrow("Unsupported attachment type: pdf");
  });

  it("uses the processor registered for the attachment type, not the first one", async () => {
    const pdf = vi.fn(async () => [{ type: "text" as const, text: "PDF TEXT" }]);
    const user = await prepareAttachmentUserMessage(
      "hi",
      [{ type: "pdf", path: "x.pdf", mimeType: "application/pdf" }],
      "/proj",
      new NodeFsPort("/"),
      [
        { type: "image", preprocess: async () => [] },
        { type: "pdf", preprocess: pdf },
      ],
    );
    expect(user.content).toEqual([{ type: "text", text: "hi" }, { type: "text", text: "PDF TEXT" }]);
  });

  it("preserves every text block when the message has several", () => {
    const stripped = stripUserAttachments(
      { role: "user", content: [{ type: "text", text: "a" }, { type: "image", data: "", mimeType: "image/png" }, { type: "text", text: "b" }], timestamp: 1 },
      [],
    );
    expect(stripped.content).toEqual([{ type: "text", text: "a" }, { type: "text", text: "b" }]);
  });
});

describe("sanitizeAttachmentEvent", () => {
  it("replaces the full user message with the stripped one on message carrying events", () => {
    const full = fullUser();
    const stripped = stripUserAttachments(full, [image]);
    const assistant = { role: "assistant", content: [], timestamp: 2 } as unknown as AgentMessage;

    const cases: AgentEvent[] = [
      { type: "message_start", message: full },
      { type: "message_end", message: full },
      { type: "message_update", message: full, assistantMessageEvent: { type: "text_delta", partial: full } as never },
      { type: "turn_end", message: full, toolResults: [] },
    ];
    for (const event of cases) {
      expect(sanitizeAttachmentEvent(event, full, stripped)).toMatchObject({ message: stripped });
    }

    const end = sanitizeAttachmentEvent({ type: "agent_end", messages: [full, assistant] }, full, stripped);
    expect(end).toEqual({ type: "agent_end", messages: [stripped, assistant] });
  });

  it("leaves events about other messages and unrelated event types untouched", () => {
    const full = fullUser();
    const stripped = stripUserAttachments(full, [image]);
    const other = { role: "assistant", content: [], timestamp: 2 } as unknown as AgentMessage;

    const messageEnd: AgentEvent = { type: "message_end", message: other };
    expect(sanitizeAttachmentEvent(messageEnd, full, stripped)).toBe(messageEnd);
    const start: AgentEvent = { type: "agent_start" };
    expect(sanitizeAttachmentEvent(start, full, stripped)).toBe(start);
    expect(sanitizeAttachmentEvent({ type: "agent_end", messages: [other] }, full, stripped)).toEqual({
      type: "agent_end",
      messages: [other],
    });
  });
});

describe("createAttachmentSanitizer", () => {
  it("returns null when there is nothing to sanitize", () => {
    expect(createAttachmentSanitizer([])).toBeNull();
  });

  it("passes events through until the user message starts, then rewrites that message everywhere", () => {
    const sanitizer = createAttachmentSanitizer([image])!;
    const full = fullUser();
    const other = { role: "assistant", content: [], timestamp: 2 } as unknown as AgentMessage;

    const untouched: AgentEvent = { type: "message_start", message: other };
    expect(sanitizer.transform(untouched)).toBe(untouched);

    const start: AgentEvent = { type: "message_start", message: full };
    const rewritten = sanitizer.transform(start);
    expect(rewritten).toMatchObject({ message: { content: [{ type: "text", text: "describe this" }], _attachments: [image] } });
    expect(JSON.stringify(rewritten)).not.toContain("AAAA");
    expect(start.message).toBe(full);

    const end: AgentEvent = { type: "agent_end", messages: [full, other] };
    expect(sanitizer.transform(end)).toEqual({
      type: "agent_end",
      messages: [(rewritten as { message: AgentMessage }).message, other],
    });
    expect(end.messages[0]).toBe(full);
  });

  it("only latches onto the first user message of the run", () => {
    const sanitizer = createAttachmentSanitizer([image])!;
    sanitizer.transform({ type: "message_start", message: fullUser() });
    const second = { ...fullUser(), timestamp: 2 } as AgentMessage;

    const event: AgentEvent = { type: "message_start", message: second };
    expect(sanitizer.transform(event)).toBe(event);
  });

  it("finalize swaps the in-memory full message for the stripped one and reports the pair", () => {
    const sanitizer = createAttachmentSanitizer([image])!;
    const full = fullUser();
    const other = { role: "assistant", content: [], timestamp: 2 } as unknown as AgentMessage;
    sanitizer.transform({ type: "message_start", message: full });

    const result = sanitizer.finalize([other, full]);

    expect(result.messages).toEqual([other, result.pair!.stripped]);
    expect(result.pair!.full).toBe(full);
    expect(result.pair!.stripped).toMatchObject({ _attachments: [image] });
    expect(JSON.stringify(result.messages)).not.toContain("AAAA");
  });

  it("finalize returns the buffer unchanged when no user message was seen", () => {
    const sanitizer = createAttachmentSanitizer([image])!;
    const messages: AgentMessage[] = [{ role: "assistant", content: [], timestamp: 2 } as unknown as AgentMessage];

    expect(sanitizer.finalize(messages)).toEqual({ messages, pair: null });
  });
});
