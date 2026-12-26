import { beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchMessage } from "./message-helper.js";

type EventModule = typeof import("../runtime/events.js");

interface PostedMessage {
  type: string;
  subscriptionId: string;
  event?: string;
  filter?: { path?: string; prefix?: string } | undefined;
}

let messages: PostedMessage[];

async function useEvents(): Promise<EventModule> {
  const mod = await import("../runtime/events.js");
  mod.installEventListener();
  return mod;
}

beforeEach(() => {
  vi.resetModules();
  messages = [];
  Object.defineProperty(window, "parent", {
    value: {
      postMessage: vi.fn((message: PostedMessage) => {
        messages.push(message);
      }),
    },
    configurable: true,
  });
});

describe("events.on (file:update)", () => {
  it("registers a path-filtered file:update subscription and returns an idempotent cleanup", async () => {
    const { events } = await useEvents();
    const cleanup = events.on("file:update", { path: "world/data.json" }, vi.fn());

    expect(messages[0]).toMatchObject({
      type: "spherse:event-subscribe",
      event: "file:update",
      filter: { path: "world/data.json" },
    });

    cleanup();
    cleanup();
    expect(messages.filter((message) => message.type === "spherse:event-unsubscribe")).toHaveLength(1);
    expect(messages[1].subscriptionId).toBe(messages[0].subscriptionId);
  });

  it("registers a prefix-filtered file:update subscription", async () => {
    const { events } = await useEvents();
    events.on("file:update", { prefix: "notes/" }, vi.fn());
    expect(messages[0]).toMatchObject({
      type: "spherse:event-subscribe",
      event: "file:update",
      filter: { prefix: "notes" },
    });

    events.on("file:update", { prefix: "" }, vi.fn());
    expect(messages[1]).toMatchObject({
      type: "spherse:event-subscribe",
      event: "file:update",
      filter: { prefix: "" },
    });
  });

  it("delivers only parent-sourced messages for the matching subscription id", async () => {
    const { events } = await useEvents();
    const handler = vi.fn();
    events.on("file:update", { path: "world/data.json" }, handler);
    const subscriptionId = messages[0].subscriptionId;

    dispatchMessage(
      {
        type: "spherse:event",
        event: "file:update",
        subscriptionId,
        payload: { path: "world/spoof.json" },
      },
      {},
    );
    dispatchMessage({
      type: "spherse:event",
      event: "file:update",
      subscriptionId: "other",
      payload: { path: "world/data.json" },
    });
    dispatchMessage({
      type: "spherse:event",
      event: "file:update",
      subscriptionId,
      payload: { path: "world/data.json" },
    });

    expect(handler).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledWith({ path: "world/data.json" });
  });

  it("rejects invalid, ambiguous, or .spherse filters", async () => {
    const { events } = await useEvents();
    expect(() => events.on("file:update", { path: "" }, vi.fn())).toThrow("spherse:invalid_event_filter");
    expect(() =>
      events.on(
        "file:update",
        { path: "a.md", prefix: "a" } as unknown as { path: string },
        vi.fn(),
      ),
    ).toThrow("spherse:invalid_event_filter");
    expect(() =>
      events.on("file:update", {} as unknown as { path: string }, vi.fn()),
    ).toThrow("spherse:invalid_event_filter");
    expect(() => events.on("file:update", { path: ".spherse/project.yaml" }, vi.fn())).toThrow(
      "spherse:invalid_event_filter",
    );
    expect(() => events.on("file:update", { path: ".Spherse/theme.css" }, vi.fn())).toThrow(
      "spherse:invalid_event_filter",
    );
    expect(() => events.on("file:update", { prefix: ".spherse/agents" }, vi.fn())).toThrow(
      "spherse:invalid_event_filter",
    );
  });
});

describe("events.on (navigate, host:change, session:update, agent:update)", () => {
  it("registers unfiltered subscriptions and rejects non-function handlers or unsupported events", async () => {
    const { events } = await useEvents();
    const cleanup = events.on("navigate", vi.fn());
    expect(messages[0]).toMatchObject({ type: "spherse:event-subscribe", event: "navigate" });
    expect(messages[0].filter).toBeUndefined();
    cleanup();
    cleanup();
    expect(messages.filter((m) => m.type === "spherse:event-unsubscribe")).toHaveLength(1);

    expect(() => events.on("navigate", undefined as unknown as () => void)).toThrow(
      "spherse:invalid_event_handler",
    );
    expect(() =>
      (events.on as (event: string, handler: () => void) => () => void)("unknown:event", vi.fn()),
    ).toThrow("spherse:unsupported_event");
  });

  it("delivers navigate, session:update, agent:update, and updates cached host on host:change", async () => {
    const { events } = await useEvents();
    const { peekHost } = await import("../runtime/host.js");
    const navHandler = vi.fn();
    const hostHandler = vi.fn();
    const sessionHandler = vi.fn();
    const agentHandler = vi.fn();

    events.on("navigate", navHandler);
    events.on("host:change", hostHandler);
    events.on("session:update", sessionHandler);
    events.on("agent:update", agentHandler);

    const [navSub, hostSub, sessionSub, agentSub] = messages.map((m) => m.subscriptionId);

    dispatchMessage({
      type: "spherse:event",
      event: "navigate",
      subscriptionId: navSub,
      payload: { kind: "file", path: "todo/事务簿.html" },
    });
    const hostPayload = {
      surface: "desktop" as const,
      viewport: "wide" as const,
      locale: "zh-CN",
      colorScheme: "dark" as const,
      container: "home" as const,
      project: { id: "p1", name: "Demo" },
      capabilities: {
        floatingChat: true,
        floatingContent: true,
        splitPane: true,
        fileUpload: true,
        fileDownload: true,
        agentTrigger: true,
        clipboardWrite: true,
      },
    };
    dispatchMessage({
      type: "spherse:event",
      event: "host:change",
      subscriptionId: hostSub,
      payload: hostPayload,
    });
    dispatchMessage({
      type: "spherse:event",
      event: "session:update",
      subscriptionId: sessionSub,
      payload: { agentId: "a1", sessionId: "s1", action: "created" },
    });
    dispatchMessage({
      type: "spherse:event",
      event: "agent:update",
      subscriptionId: agentSub,
      payload: { agentId: "a1", action: "updated" },
    });

    expect(navHandler).toHaveBeenCalledWith({ kind: "file", path: "todo/事务簿.html" });
    expect(hostHandler).toHaveBeenCalledWith(hostPayload);
    expect(peekHost()).toEqual(hostPayload);
    expect(sessionHandler).toHaveBeenCalledWith({ agentId: "a1", sessionId: "s1", action: "created" });
    expect(agentHandler).toHaveBeenCalledWith({ agentId: "a1", action: "updated" });
  });
});

describe("resolveEventPath & resolveEventPrefix", () => {
  it("preserves project-relative paths and resolves dot-relative paths against preview URL", async () => {
    const { resolveEventPath, resolveEventPrefix } = await useEvents();
    expect(
      resolveEventPath("world/data.json", "http://localhost/api/projects/p1/preview/pages/dashboard.html"),
    ).toBe("world/data.json");
    expect(
      resolveEventPath("./data.json", "http://localhost/api/projects/p1/preview/pages/dashboard.html"),
    ).toBe("pages/data.json");
    expect(
      resolveEventPath("../shared/data.json", "http://localhost/api/projects/p1/preview/pages/dashboard.html"),
    ).toBe("shared/data.json");

    expect(
      resolveEventPrefix("", "http://localhost/api/projects/p1/preview/pages/dashboard.html"),
    ).toBe("");
    expect(
      resolveEventPrefix("./", "http://localhost/api/projects/p1/preview/pages/dashboard.html"),
    ).toBe("pages");
    expect(
      resolveEventPrefix("../", "http://localhost/api/projects/p1/preview/pages/dashboard.html"),
    ).toBe("");
    expect(
      resolveEventPrefix("../../", "http://localhost/api/projects/p1/preview/pages/dashboard.html"),
    ).toBeNull();
  });

  it("resolves ticketed base URLs and decodes segments", async () => {
    const { resolveEventPath } = await useEvents();
    expect(
      resolveEventPath("./%E8%B5%84%E6%96%99.json", "http://localhost/api/projects/p1/preview/__ticket/tkt123/pages/"),
    ).toBe("pages/资料.json");
    expect(
      resolveEventPath("./data.json", "https://sandbox.spherse.org/__host/h1/api/projects/p1/preview/pages/card.html"),
    ).toBe("pages/data.json");
    expect(
      resolveEventPath("./data.json", "http://localhost/api/projects/p1/preview/__ticket/tkt123/preview/demo/index.html"),
    ).toBe("preview/demo/data.json");
    expect(
      resolveEventPath("./data.json", "https://example.com/dev/browser/api/projects/p1/preview/preview/index.html"),
    ).toBe("preview/data.json");
    expect(
      resolveEventPath("./data.json", "https://sandbox.spherse.org/__host/h1/api/projects/p1/preview/preview/card.html"),
    ).toBe("preview/data.json");
  });

  it("resolves dot-relative paths and rejects root escape in opaque srcDoc with fetch proxy baseDir", async () => {
    const { resolveEventPath, resolveEventPrefix } = await useEvents();
    window.__SPHERSE_FETCH_PROXY__ = { baseDir: "pages/" };
    try {
      expect(resolveEventPath("./data.json", "about:srcdoc")).toBe("pages/data.json");
      expect(resolveEventPath("../shared/a.json", "about:srcdoc")).toBe("shared/a.json");
      expect(resolveEventPath("../../escape.json", "about:srcdoc")).toBeNull();
      expect(resolveEventPrefix("./", "about:srcdoc")).toBe("pages");
      expect(resolveEventPrefix("../", "about:srcdoc")).toBe("");
      expect(resolveEventPrefix("../../notes", "about:srcdoc")).toBeNull();
    } finally {
      delete window.__SPHERSE_FETCH_PROXY__;
    }
  });

  it("rejects root escapes, absolute paths, URLs, and .spherse targets", async () => {
    const { resolveEventPath, resolveEventPrefix } = await useEvents();
    expect(resolveEventPath("../data.json", "http://localhost/api/projects/p1/preview/")).toBeNull();
    expect(resolveEventPath("./data.json", "about:srcdoc")).toBeNull();
    expect(resolveEventPath("/etc/passwd", "http://localhost/api/projects/p1/preview/")).toBeNull();
    expect(resolveEventPath("https://evil.com/a.json", "http://localhost/api/projects/p1/preview/")).toBeNull();
    expect(resolveEventPath(".SPHERSE/project.yaml", "http://localhost/api/projects/p1/preview/")).toBeNull();
    expect(resolveEventPath("./%2e/.spherse/project.yaml", "http://localhost/api/projects/p1/preview/")).toBeNull();
    expect(resolveEventPath("./%2e/data.json", "http://localhost/api/projects/p1/preview/pages/app.html")).toBe(
      "pages/data.json",
    );
    expect(resolveEventPrefix(".spherse", "http://localhost/api/projects/p1/preview/")).toBeNull();
  });
});
