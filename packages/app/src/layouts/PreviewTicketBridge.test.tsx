import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePreviewTicketStore } from "../stores/preview-ticket-store";
import { PreviewTicketBridge } from "./PreviewTicketBridge";

let reconnectHandler: (() => void) | null = null;

vi.mock("../context/project-context", () => ({
  useProjectCtx: () => ({ projectId: "p1", projectRoot: "/tmp/p1" }),
}));

vi.mock("../lib/use-connection", () => ({
  useConnection: () => ({ baseUrl: "https://remote.spherse.test", accessToken: "secret-token" }),
}));

vi.mock("../hooks/useReconnectedSync", () => ({
  useReconnectedSync: (cb: () => void) => {
    reconnectHandler = cb;
  },
}));

describe("PreviewTicketBridge", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    reconnectHandler = null;
    usePreviewTicketStore.getState().clearAll();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("issues ticket with bodyless POST, silently rotates at half TTL, and bumps epoch on reconnect", async () => {
    const fetchMock = vi.fn();
    let seq = 0;
    fetchMock.mockImplementation(async () => {
      seq += 1;
      return new Response(
        JSON.stringify({
          ticket: `ticket-${seq}`,
          expiresAt: Date.now() + 200_000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<PreviewTicketBridge />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://remote.spherse.test/api/projects/p1/preview-ticket");
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
    expect(init.headers).toEqual({ Authorization: "Bearer secret-token" });

    expect(usePreviewTicketStore.getState().byProject.p1).toMatchObject({
      ticket: "ticket-1",
      readyEpoch: 1,
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(usePreviewTicketStore.getState().byProject.p1).toMatchObject({
      ticket: "ticket-2",
      readyEpoch: 1,
    });

    await act(async () => {
      reconnectHandler?.();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(usePreviewTicketStore.getState().byProject.p1).toMatchObject({
      ticket: "ticket-3",
      readyEpoch: 2,
    });
  });

  it("retries with exponential backoff on failure", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ticket: "recovered", expiresAt: Date.now() + 200_000 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    render(<PreviewTicketBridge />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(usePreviewTicketStore.getState().byProject.p1).toBeUndefined();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(usePreviewTicketStore.getState().byProject.p1?.ticket).toBe("recovered");
  });
});
