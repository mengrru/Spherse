import { describe, expect, it, vi } from "vitest";
import { chatScope } from "@spherse/contracts";
import { NotFoundError } from "@spherse/core";
import type { ChatAttachment } from "../../host/ports.js";
import { RpcAppError } from "../../host/index.js";
import { call, createFixture, flush } from "./connection-test-support.js";

const CHAT_SCOPE = chatScope("p1", "a1", "s1");

describe("RpcConnectionHandler frames", () => {
  it("answers ping with pong for string, bytes and object frames", () => {
    const h = createFixture();

    h.receive({ type: "ping" });
    h.handler.onMessage(new TextEncoder().encode(JSON.stringify({ type: "ping" })));
    h.handler.onMessage({ type: "ping" });

    expect(h.frames()).toEqual([{ type: "pong" }, { type: "pong" }, { type: "pong" }]);
  });

  it("ignores frames that are not json or not valid client frames", async () => {
    const h = createFixture();

    h.handler.onMessage(Buffer.from("not json"));
    h.handler.onMessage(Buffer.from("[1,2]"));
    h.receive({ type: "result", id: 1, ok: true });
    h.receive({ type: "call", id: 1 });
    h.receive({ type: "call", id: 0, method: "probe.echo" });
    await flush();

    expect(h.frames()).toEqual([]);
    expect(h.projectHandler).not.toHaveBeenCalled();
  });

  it("ignores every later frame once a close frame has arrived", async () => {
    const h = createFixture();

    h.receive({ type: "close" });
    h.receive({ type: "ping" });
    h.receive({ type: "sub", id: 11, scope: CHAT_SCOPE });
    h.receive({ type: "call", id: 12, method: "probe.echo" });
    await flush();

    expect(h.frames()).toEqual([]);
    expect(h.hub.attach).not.toHaveBeenCalled();
    expect(h.projectHandler).not.toHaveBeenCalled();
  });

  it("routes call frames through the dispatcher and hands the handler itself to the method as the connection", async () => {
    const h = createFixture();

    expect(await call(h, "probe.echo", { value: "x" })).toEqual({ type: "result", id: 1, ok: true, data: { value: "x" } });
    expect(await call(h, "probe.echo")).toEqual({ type: "result", id: 2, ok: true, data: { value: null } });
    expect(await call(h, "probe.project", { projectId: "p1", value: "y" })).toEqual({
      type: "result",
      id: 3,
      ok: true,
      data: { params: { projectId: "p1", value: "y" } },
    });

    expect(h.projectHandler).toHaveBeenCalledTimes(1);
    expect(h.seenConnections).toEqual([h.handler]);
    expect(h.resolveProject).toHaveBeenCalledTimes(1);
    expect(h.resolveProject).toHaveBeenCalledWith("p1");
  });

  it("returns the dispatcher error codes for unknown methods, invalid params, unknown projects and failing handlers", async () => {
    const h = createFixture();

    expect(await call(h, "probe.nope")).toMatchObject({ type: "result", ok: false, error: { code: -32601 } });
    expect(await call(h, "probe.echo", { value: 7 })).toMatchObject({ ok: false, error: { code: -32602 } });
    expect(await call(h, "probe.project", { projectId: "nobody" })).toMatchObject({
      type: "result",
      ok: false,
      error: { code: 100, message: "Unknown project: nobody" },
    });
    expect(await call(h, "probe.fail")).toMatchObject({ type: "result", ok: false, error: { code: -32603, message: "boom" } });
    expect(await call(h, "probe.conflict")).toMatchObject({
      type: "result",
      ok: false,
      error: { code: 102, message: "already running", data: { retry: false } },
    });
  });
});

describe("RpcConnectionHandler chat subscriptions", () => {
  it("hands handle.sessions of the resolved project to the hub and acks with an empty snapshot", () => {
    const h = createFixture();

    h.receive({ type: "sub", id: 11, scope: CHAT_SCOPE });

    expect(h.frames()).toEqual([{ type: "snapshot", id: 11, events: [] }]);
    expect(h.resolveProject).toHaveBeenCalledWith("p1");
    expect(h.hub.attach).toHaveBeenCalledTimes(1);
    expect(h.hub.attach.mock.calls[0].slice(0, 4)).toEqual([
      h.resolveProject.mock.results[0].value.handle.sessions,
      "a1",
      "s1",
      expect.any(Function),
    ]);
    expect(h.hub.attach.mock.calls[0][4]).toBeUndefined();
  });

  it("passes the replay cursor through", () => {
    const h = createFixture();

    h.receive({ type: "sub", id: 11, scope: CHAT_SCOPE, since: 5 });

    expect(h.hub.attach.mock.calls[0][4]).toEqual({ since: 5 });
  });

  it("forwards hub events as rpc event frames, stamping the event time or the wall clock", () => {
    const h = createFixture();
    h.receive({ type: "sub", id: 11, scope: CHAT_SCOPE });
    const before = Date.now();

    h.hub.emit({ type: "assistant_delta", seq: 10, time: 123, data: { text: "hi" } });
    h.hub.emit({ seq: 11 });

    const events = h.frames().slice(1);
    expect(events[0]).toEqual({
      type: "event",
      scope: CHAT_SCOPE,
      event: "assistant_delta",
      payload: { type: "assistant_delta", seq: 10, time: 123, data: { text: "hi" } },
      ts: 123,
    });
    expect(events[1]).toEqual({ type: "event", scope: CHAT_SCOPE, event: "unknown", payload: { seq: 11 }, ts: expect.any(Number) });
    expect(events[1].ts).toBeGreaterThanOrEqual(before);
  });

  it("exposes the live attachment through chatAttachment while the scope is subscribed", () => {
    const h = createFixture();
    expect(h.handler.chatAttachment("p1", "a1", "s1")).toBeUndefined();

    h.receive({ type: "sub", id: 11, scope: CHAT_SCOPE });

    expect(h.handler.chatAttachment("p1", "a1", "s1")).toBe(h.hub.attachments[0]);
    expect(h.handler.chatAttachment("p1", "a1", "s2")).toBeUndefined();
    expect(h.handler.chatAttachment("p2", "a1", "s1")).toBeUndefined();
  });

  it("rejects the subscription with 100 and RUNTIME_CLOSED errorCode when the project is unknown", () => {
    const h = createFixture();

    h.receive({ type: "sub", id: 12, scope: chatScope("nobody", "a1", "s1") });

    expect(h.frames()).toEqual([
      {
        type: "result",
        id: 12,
        ok: false,
        error: { code: 100, message: "Unknown project", data: { errorCode: "RUNTIME_CLOSED" } },
      },
    ]);
    expect(h.hub.attach).not.toHaveBeenCalled();
  });

  it("surfaces an error thrown by the project lookup with its code, message, and errorCode", () => {
    const h = createFixture();
    h.resolveProject.mockImplementationOnce(() => {
      throw new RpcAppError(100, "Unknown project");
    });

    h.receive({ type: "sub", id: 12, scope: CHAT_SCOPE });

    expect(h.frames()).toEqual([
      {
        type: "result",
        id: 12,
        ok: false,
        error: { code: 100, message: "Unknown project", data: { errorCode: "RUNTIME_CLOSED" } },
      },
    ]);
    expect(h.hub.attach).not.toHaveBeenCalled();
  });

  it("surfaces a hub that refuses the subscription with its code, message, and errorCode", () => {
    const h = createFixture();
    h.hub.attach.mockImplementationOnce(() => {
      throw new RpcAppError(100, "Project runtime is not available");
    });

    h.receive({ type: "sub", id: 12, scope: CHAT_SCOPE });

    expect(h.frames()).toEqual([
      {
        type: "result",
        id: 12,
        ok: false,
        error: {
          code: 100,
          message: "Project runtime is not available",
          data: { errorCode: "RUNTIME_CLOSED" },
        },
      },
    ]);
  });

  it("reports a failed attachment readiness as an error event with classified code on the scope", async () => {
    const h = createFixture();
    h.hub.attach.mockReturnValueOnce({
      ready: Promise.reject(new NotFoundError('Session "s1" is not active')),
      close: vi.fn(),
    } as unknown as ChatAttachment);

    h.receive({ type: "sub", id: 13, scope: CHAT_SCOPE });
    expect(h.frames()).toEqual([{ type: "snapshot", id: 13, events: [] }]);

    await flush();

    expect(h.frames()[1]).toMatchObject({
      type: "event",
      scope: CHAT_SCOPE,
      event: "error",
      payload: {
        type: "error",
        message: 'Session "s1" is not active',
        code: "SESSION_NOT_FOUND",
      },
    });
  });

  it("replaces the previous attachment when the same scope is subscribed again", () => {
    const h = createFixture();

    h.receive({ type: "sub", id: 11, scope: CHAT_SCOPE });
    h.receive({ type: "sub", id: 12, scope: CHAT_SCOPE });

    expect(h.hub.attach).toHaveBeenCalledTimes(2);
    expect(h.hub.attachments[0].close).toHaveBeenCalledTimes(1);
    expect(h.hub.attachments[1].close).not.toHaveBeenCalled();
    expect(h.handler.chatAttachment("p1", "a1", "s1")).toBe(h.hub.attachments[1]);
  });

  it("closes the attachment on unsub, also for scopes that were never subscribed", () => {
    const h = createFixture();
    h.receive({ type: "sub", id: 11, scope: CHAT_SCOPE });

    h.receive({ type: "unsub", id: 12, scope: CHAT_SCOPE });

    expect(h.frames()[1]).toEqual({ type: "result", id: 12, ok: true, data: { ok: true } });
    expect(h.hub.attachments[0].close).toHaveBeenCalledTimes(1);
    expect(h.handler.chatAttachment("p1", "a1", "s1")).toBeUndefined();

    h.receive({ type: "unsub", id: 13, scope: CHAT_SCOPE });

    expect(h.frames()[2]).toEqual({ type: "result", id: 13, ok: true, data: { ok: true } });
    expect(h.hub.attachments[0].close).toHaveBeenCalledTimes(1);
  });

  it("closes every chat attachment when the connection closes", () => {
    const h = createFixture();
    h.receive({ type: "sub", id: 11, scope: chatScope("p1", "a1", "s1") });
    h.receive({ type: "sub", id: 12, scope: chatScope("p1", "a2", "s2") });

    h.handler.onClose();

    expect(h.hub.attachments[0].close).toHaveBeenCalledTimes(1);
    expect(h.hub.attachments[1].close).toHaveBeenCalledTimes(1);
    expect(h.handler.chatAttachment("p1", "a1", "s1")).toBeUndefined();
  });

  it("closes every chat attachment on a close frame, without answering it", () => {
    const h = createFixture();
    h.receive({ type: "sub", id: 11, scope: chatScope("p1", "a1", "s1") });
    h.receive({ type: "sub", id: 12, scope: chatScope("p1", "a2", "s2") });

    h.receive({ type: "close" });

    expect(h.hub.attachments[0].close).toHaveBeenCalledTimes(1);
    expect(h.hub.attachments[1].close).toHaveBeenCalledTimes(1);
    expect(h.handler.chatAttachment("p1", "a1", "s1")).toBeUndefined();
    expect(h.frames().map((frame) => frame.type)).toEqual(["snapshot", "snapshot"]);
  });
});
