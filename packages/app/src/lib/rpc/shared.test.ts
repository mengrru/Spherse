import { describe, expect, it, afterEach, vi } from "vitest";
import type { RpcTransport } from "@spherse/rpc";
import {
  createEphemeralRpcClient,
  disposeOtherSharedRpcClients,
  disposeSharedRpcClient,
  disposeSharedRpcClients,
  getSharedRpcClient,
  reconnectSharedRpcClientIfNeeded,
  resolveResourcePath,
  setLocalRuntimeTransportFactory,
} from "./shared";
import { createMockWebSocket, openInstance, WS_CLOSED } from "../../test/mock-web-socket";
import { useAppStore } from "../../stores/app-store";
import { useBusStore } from "../../stores/bus-store";

const fakeTransport: RpcTransport = {
  connect: vi.fn(async () => {}),
  send: vi.fn(),
  onFrame: () => () => {},
  onClosed: () => () => {},
  close: vi.fn(),
};

describe("resolveResourcePath", () => {
  afterEach(() => {
    disposeSharedRpcClients();
    setLocalRuntimeTransportFactory(null);
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("joins subpath base without double slashes", () => {
    setLocalRuntimeTransportFactory(() => fakeTransport);
    vi.stubEnv("BASE_URL", "/dev/browser/");
    expect(resolveResourcePath(window.location.origin, "/api/projects/p1/preview/a.css")).toBe(
      "/dev/browser/api/projects/p1/preview/a.css",
    );
  });

  it("keeps root base paths untouched", () => {
    setLocalRuntimeTransportFactory(() => fakeTransport);
    vi.stubEnv("BASE_URL", "/");
    expect(resolveResourcePath(window.location.origin, "/api/x")).toBe("/api/x");
  });

  it("passes through remote base urls", () => {
    expect(resolveResourcePath("http://localhost:53972", "/api/x")).toBe("http://localhost:53972/api/x");
  });
});

describe("shared rpc client lifecycle and dynamic token", () => {
  afterEach(() => {
    disposeSharedRpcClients();
    setLocalRuntimeTransportFactory(null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("reads updated token dynamically, preserves bridge authority, and reconnects on token change", async () => {
    vi.useFakeTimers();
    const mock = createMockWebSocket();
    vi.stubGlobal("WebSocket", mock.MockWebSocket);

    let bridgeToken = "tok-1";
    const client = getSharedRpcClient(
      "http://localhost:53972",
      async () => bridgeToken,
      { authority: "bridge" },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.instances).toHaveLength(1);
    expect(mock.instances[0].url).toBe("ws://localhost:53972/ws/rpc?token=tok-1");
    openInstance(mock.instances[0]);

    const sameClient = getSharedRpcClient("http://localhost:53972", () => "stale-store-token");
    expect(sameClient).toBe(client);

    bridgeToken = "tok-2";
    reconnectSharedRpcClientIfNeeded("http://localhost:53972", "tok-2");
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.instances).toHaveLength(2);
    expect(mock.instances[1].url).toBe("ws://localhost:53972/ws/rpc?token=tok-2");
  });

  it("interrupts waiting-backoff on same credentials via reconnectSharedRpcClientIfNeeded and disposes empty-key clients on disconnect", async () => {
    vi.useFakeTimers();
    const mock = createMockWebSocket();
    vi.stubGlobal("WebSocket", mock.MockWebSocket);

    const emptyClient = getSharedRpcClient("", () => null);
    const remote = getSharedRpcClient("http://server-a", () => "same-tok");
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.instances).toHaveLength(1);
    mock.instances[0].close();

    reconnectSharedRpcClientIfNeeded("http://server-a", "same-tok");
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.instances).toHaveLength(2);
    expect(mock.instances[1].url).toBe("ws://server-a/ws/rpc?token=same-tok");

    disposeOtherSharedRpcClients("");
    expect(getSharedRpcClient("", () => null)).not.toBe(emptyClient);
    expect(getSharedRpcClient("http://server-a", () => "same-tok")).not.toBe(remote);
  });

  it("disposes remote clients by baseUrl without disposing local runtime client", async () => {
    vi.useFakeTimers();
    const mock = createMockWebSocket();
    vi.stubGlobal("WebSocket", mock.MockWebSocket);
    const localClose = vi.fn();
    setLocalRuntimeTransportFactory(() => ({
      connect: vi.fn(async () => {}),
      send: vi.fn(),
      onFrame: () => () => {},
      onClosed: () => () => {},
      close: localClose,
    }));

    const localClient = getSharedRpcClient(window.location.origin, () => null);
    const remoteA = getSharedRpcClient("http://server-a", () => "a");
    const remoteB = getSharedRpcClient("http://server-b", () => "b");
    await vi.advanceTimersByTimeAsync(0);

    disposeOtherSharedRpcClients("http://server-b");
    expect(localClose).not.toHaveBeenCalled();
    expect(getSharedRpcClient(window.location.origin, () => null)).toBe(localClient);
    expect(getSharedRpcClient("http://server-b", () => "b")).toBe(remoteB);
    expect(getSharedRpcClient("http://server-a", () => "a")).not.toBe(remoteA);

    disposeSharedRpcClient("http://server-b");
    expect(getSharedRpcClient("http://server-b", () => "b")).not.toBe(remoteB);
    expect(localClose).not.toHaveBeenCalled();
  });

  it("rotates Desktop token end-to-end across bus-store, app-store, shared.ts, and RpcWsTransport", async () => {
    vi.useFakeTimers();
    const mock = createMockWebSocket();
    vi.stubGlobal("WebSocket", mock.MockWebSocket);
    useBusStore.getState().teardown();
    useAppStore.setState({
      connection: { baseUrl: "", accessToken: null },
      projects: new Map(),
      activeProjectId: null,
      initializing: false,
    });

    let currentToken = "tok-initial";
    const bridge = {
      surface: "desktop" as const,
      getServerBaseUrl: vi.fn(async () => "http://localhost:53972"),
      getServerAccessToken: vi.fn(async () => currentToken),
    } as never;

    const initPromise = useBusStore.getState().init(bridge);
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.instances).toHaveLength(1);
    expect(mock.instances[0].url).toBe("ws://localhost:53972/ws/rpc?token=tok-initial");
    openInstance(mock.instances[0]);
    await initPromise;
    expect(useBusStore.getState().status).toBe("open");

    currentToken = "tok-rotated";
    await useAppStore.getState().refreshConnection(bridge);
    await vi.advanceTimersByTimeAsync(0);

    expect(mock.instances).toHaveLength(2);
    expect(mock.instances[1].url).toBe("ws://localhost:53972/ws/rpc?token=tok-rotated");
    openInstance(mock.instances[1]);
    expect(useBusStore.getState().status).toBe("open");

    const clientBeforeSwitch = getSharedRpcClient("http://localhost:53972", () => "tok-rotated");
    const switchedBridge = {
      surface: "desktop" as const,
      getServerBaseUrl: vi.fn(async () => "http://localhost:53999"),
      getServerAccessToken: vi.fn(async () => "tok-other"),
    } as never;
    await useAppStore.getState().refreshConnection(switchedBridge);
    expect(getSharedRpcClient("http://localhost:53972", () => "tok-rotated")).not.toBe(
      clientBeforeSwitch,
    );

    useBusStore.getState().teardown();
  });

  it("createEphemeralRpcClient fails fast on CloseEvent 1006 with zero retries, stays isolated from shared pool, and disposes cleanly", async () => {
    vi.useFakeTimers();
    const mock = createMockWebSocket();
    vi.stubGlobal("WebSocket", mock.MockWebSocket);

    const sharedClient = getSharedRpcClient("http://localhost:53972", () => "shared-tok", {
      authority: "bridge",
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.instances).toHaveLength(1);
    openInstance(mock.instances[0]);

    const ephemeral = createEphemeralRpcClient("http://localhost:53972", "bad-tok");
    expect(ephemeral).not.toBe(sharedClient);
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.instances).toHaveLength(2);
    expect(mock.instances[1].url).toBe("ws://localhost:53972/ws/rpc?token=bad-tok");

    const callPromise = ephemeral.call("connection.projects");
    mock.instances[1].readyState = WS_CLOSED;
    mock.instances[1].onclose?.({ code: 1006, reason: "" } as CloseEvent);

    await expect(callPromise).rejects.toThrow(/rpc transport failed/);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(mock.instances).toHaveLength(2);
    ephemeral.dispose();

    expect(getSharedRpcClient("http://localhost:53972", () => "ignored")).toBe(sharedClient);

    const disposable = createEphemeralRpcClient("http://localhost:53972", "good-tok");
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.instances).toHaveLength(3);
    openInstance(mock.instances[2]);
    const inFlight = disposable.call("connection.projects");
    disposable.dispose();
    await expect(inFlight).rejects.toThrow();
    expect(mock.instances[2].readyState).toBe(3);
  });
});
