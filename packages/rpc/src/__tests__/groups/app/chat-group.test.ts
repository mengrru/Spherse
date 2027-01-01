import { afterEach, describe, expect, it, vi } from "vitest";
import { NotFoundError } from "@spherse/core";
import type { ChatAttachment } from "../../../host/ports.js";
import { chatGroup } from "../../../methods/chat-group.js";
import { appHarnessPool, subscribedConn } from "./app-test-support.js";

const SESSION = { projectId: "p1", agentId: "a1", sessionId: "s1" };
const NOT_SUBSCRIBED = {
  code: 102,
  message: "Not subscribed to session",
  data: { code: "not_subscribed" },
};

describe("rpc-chat group", () => {
  const pool = appHarnessPool();
  afterEach(() => pool.disposeAll());

  it("is a required group without inject or extra config, owning the five chat methods", () => {
    expect(chatGroup.name).toBe("rpc-chat");
    expect(chatGroup.inject).toBeUndefined();
    expect(chatGroup.optional).toBe(false);
    expect([...chatGroup.methodSchemas.keys()]).toEqual([
      "chat.send",
      "chat.retry",
      "chat.withdraw",
      "chat.abort",
      "chat.resolveControlRequest",
    ]);
  });

  it("registers exactly the five chat methods on the host ctx", async () => {
    const harness = await pool.create({ groups: [chatGroup] });

    expect([...harness.rpc.methods.keys()]).toEqual([...chatGroup.methodSchemas.keys()]);
  });

  it("chat.send forwards content, default attachments and clientId to the subscribed attachment", async () => {
    const harness = await pool.create({ groups: [chatGroup] });
    const { conn, attachment, chatAttachment } = subscribedConn();

    const frame = await harness.call("chat.send", { ...SESSION, content: "hello" }, conn);

    expect(frame).toEqual({ type: "result", id: 1, ok: true, data: { ok: true } });
    expect(chatAttachment).toHaveBeenCalledTimes(1);
    expect(chatAttachment).toHaveBeenCalledWith("p1", "a1", "s1");
    expect(attachment.sendMessage.mock.calls).toEqual([["hello", [], undefined]]);
  });

  it("chat.send passes attachments and clientId through as the same objects", async () => {
    const harness = await pool.create({ groups: [chatGroup] });
    const { conn, attachment } = subscribedConn();
    const attachments = [{ type: "image", path: "a.png", mimeType: "image/png" }];

    expect(await harness.call("chat.send", { ...SESSION, content: "hi", clientId: "c1", attachments }, conn)).toMatchObject({
      ok: true,
      data: { ok: true },
    });

    expect(attachment.sendMessage).toHaveBeenCalledTimes(1);
    expect(attachment.sendMessage.mock.calls[0]).toHaveLength(3);
    expect(attachment.sendMessage.mock.calls[0][0]).toBe("hi");
    expect(attachment.sendMessage.mock.calls[0][1]).toBe(attachments);
    expect(attachment.sendMessage.mock.calls[0][2]).toBe("c1");
  });

  it("chat.send rejects without a subscription", async () => {
    const harness = await pool.create({ groups: [chatGroup] });

    expect(await harness.call("chat.send", { ...SESSION, content: "hello" })).toEqual({
      type: "result",
      id: 1,
      ok: false,
      error: NOT_SUBSCRIBED,
    });
  });

  it("chat.send rejects empty or whitespace-only content without attachments, and allows attachment-only send", async () => {
    const harness = await pool.create({ groups: [chatGroup] });
    const { conn, attachment } = subscribedConn();

    expect(await harness.call("chat.send", { ...SESSION, content: "" }, conn)).toEqual({
      type: "result",
      id: 1,
      ok: false,
      error: { code: -32602, message: "Invalid params for chat.send: content or attachments are required" },
    });
    expect(await harness.call("chat.send", { ...SESSION, content: "   " }, conn)).toEqual({
      type: "result",
      id: 2,
      ok: false,
      error: { code: -32602, message: "Invalid params for chat.send: content or attachments are required" },
    });
    expect(attachment.sendMessage).not.toHaveBeenCalled();

    const fileAttachments = [
      {
        type: "file" as const,
        path: ".spherse/attachments/1-abcdef12.pdf",
        mimeType: "application/pdf",
        name: "spec.pdf",
        size: 128,
      },
    ];
    expect(
      await harness.call(
        "chat.send",
        { ...SESSION, content: "", attachments: fileAttachments, clientId: "c-file" },
        conn,
      ),
    ).toEqual({ type: "result", id: 3, ok: true, data: { ok: true } });
    expect(attachment.sendMessage).toHaveBeenCalledWith("", fileAttachments, "c-file");
  });

  it("chat.retry and chat.withdraw each call their counterpart on the attachment", async () => {
    const harness = await pool.create({ groups: [chatGroup] });
    const { conn, attachment } = subscribedConn();

    expect(await harness.call("chat.retry", SESSION, conn)).toMatchObject({ ok: true, data: { ok: true } });
    expect(await harness.call("chat.withdraw", SESSION, conn)).toMatchObject({ ok: true, data: { ok: true } });

    expect(attachment.retryLastTurn.mock.calls).toEqual([[]]);
    expect(attachment.withdrawLastTurn.mock.calls).toEqual([[]]);
    expect(attachment.sendMessage).not.toHaveBeenCalled();
  });

  it("chat.abort aborts only once ready resolves", async () => {
    const harness = await pool.create({ groups: [chatGroup] });
    let markReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      markReady = resolve;
    });
    const { conn, attachment } = subscribedConn(ready);

    const pending = harness.call("chat.abort", SESSION, conn);
    await Promise.resolve();
    await Promise.resolve();
    expect(attachment.abort).not.toHaveBeenCalled();

    markReady();
    expect(await pending).toEqual({ type: "result", id: 1, ok: true, data: { ok: true } });
    expect(attachment.abort.mock.calls).toEqual([[]]);
  });

  it("chat.abort surfaces a failed ready as 102 with classified errorCode and does not abort", async () => {
    const harness = await pool.create({ groups: [chatGroup] });
    const rejected = Promise.reject(new Error("restore failed"));
    rejected.catch(() => {});
    const { conn, attachment } = subscribedConn(rejected);

    expect(await harness.call("chat.abort", SESSION, conn)).toEqual({
      type: "result",
      id: 1,
      ok: false,
      error: { code: 102, message: "Session not ready", data: { errorCode: "TRANSIENT" } },
    });
    expect(attachment.abort).not.toHaveBeenCalled();
  });

  it("chat.abort preserves the underlying ready rejection errorCode", async () => {
    const harness = await pool.create({ groups: [chatGroup] });
    const rejected = Promise.reject(new NotFoundError('Session "s1" is not active'));
    rejected.catch(() => {});
    const { conn, attachment } = subscribedConn(rejected);

    expect(await harness.call("chat.abort", SESSION, conn)).toEqual({
      type: "result",
      id: 1,
      ok: false,
      error: { code: 102, message: "Session not ready", data: { errorCode: "SESSION_NOT_FOUND" } },
    });
    expect(attachment.abort).not.toHaveBeenCalled();
  });

  it("chat.send attaches classified errorCode in error.data on rejection", async () => {
    const harness = await pool.create({ groups: [chatGroup] });
    const { conn, attachment } = subscribedConn();
    attachment.sendMessage.mockRejectedValueOnce(new Error("Session already has a turn in progress"));

    expect(await harness.call("chat.send", { ...SESSION, content: "hi" }, conn)).toMatchObject({
      type: "result",
      id: 1,
      ok: false,
      error: { data: { errorCode: "SESSION_BUSY" } },
    });
  });

  it("chat.resolveControlRequest forwards approval and question decisions", async () => {
    const harness = await pool.create({ groups: [chatGroup] });
    const { conn, attachment } = subscribedConn();

    expect(
      await harness.call(
        "chat.resolveControlRequest",
        { ...SESSION, requestId: "r1", kind: "approval", approved: false, reason: "no" },
        conn,
      ),
    ).toMatchObject({ ok: true, data: { ok: true } });
    expect(
      await harness.call("chat.resolveControlRequest", { ...SESSION, requestId: "r2", kind: "question", answer: "yes" }, conn),
    ).toMatchObject({ ok: true, data: { ok: true } });

    expect(attachment.resolveControlRequest.mock.calls).toEqual([
      ["r1", { approved: false, reason: "no" }],
      ["r2", { answer: "yes", timedOut: false }],
    ]);
  });

  it("chat.resolveControlRequest omits reason when the approval carries none", async () => {
    const harness = await pool.create({ groups: [chatGroup] });
    const { conn, attachment } = subscribedConn();

    await harness.call("chat.resolveControlRequest", { ...SESSION, requestId: "r3", kind: "approval", approved: true }, conn);

    expect(attachment.resolveControlRequest.mock.calls).toHaveLength(1);
    expect(attachment.resolveControlRequest.mock.calls[0][0]).toBe("r3");
    expect(attachment.resolveControlRequest.mock.calls[0][1]).toMatchObject({ approved: true });
  });

  it("chat.resolveControlRequest rejects an empty question answer at the schema layer", async () => {
    const harness = await pool.create({ groups: [chatGroup] });
    const { conn, attachment } = subscribedConn();

    expect(
      await harness.call("chat.resolveControlRequest", { ...SESSION, requestId: "r1", kind: "question", answer: "" }, conn),
    ).toEqual({ type: "result", id: 1, ok: false, error: { code: -32602, message: "Invalid params for chat.resolveControlRequest" } });
    expect(attachment.resolveControlRequest).not.toHaveBeenCalled();
  });

  it.each(["chat.retry", "chat.withdraw", "chat.abort", "chat.resolveControlRequest"])(
    "%s rejects without a subscription",
    async (method) => {
      const harness = await pool.create({ groups: [chatGroup] });

      expect(await harness.call(method, { ...SESSION, requestId: "r1", kind: "approval", approved: true })).toEqual({
        type: "result",
        id: 1,
        ok: false,
        error: NOT_SUBSCRIBED,
      });
    },
  );

  it("stops forwarding as soon as the connection loses the subscription", async () => {
    const harness = await pool.create({ groups: [chatGroup] });
    const { attachment } = subscribedConn();
    const chatAttachment = vi
      .fn<(_projectId: string, _agentId: string, _sessionId: string) => ChatAttachment | undefined>()
      .mockReturnValueOnce(attachment as unknown as ChatAttachment);

    expect(await harness.call("chat.send", { ...SESSION, content: "hello" }, { chatAttachment })).toMatchObject({ ok: true });
    expect(await harness.call("chat.send", { ...SESSION, content: "again" }, { chatAttachment })).toMatchObject({
      ok: false,
      error: NOT_SUBSCRIBED,
    });

    expect(attachment.sendMessage).toHaveBeenCalledTimes(1);
  });
});
