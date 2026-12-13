import { describe, expect, it, vi } from "vitest";
import {
  EventSubscriptionRegistry,
  MAX_EVENT_SUBSCRIPTIONS_PER_SOURCE,
} from "./subscription-registry";

function createSource() {
  return { postMessage: vi.fn() };
}

describe("EventSubscriptionRegistry", () => {
  it("delivers matching file updates only to their subscribed source", () => {
    const registry = new EventSubscriptionRegistry();
    const sourceA = createSource();
    const sourceB = createSource();
    registry.subscribe(sourceA, "a", "file:update", { path: "world/data.json" });
    registry.subscribe(sourceB, "b", "file:update", { path: "other/data.json" });

    registry.dispatchFileUpdate({ path: "world\\data.json", eventType: "change" });

    expect(sourceA.postMessage).toHaveBeenCalledWith({
      type: "spherse:event",
      event: "file:update",
      subscriptionId: "a",
      payload: { path: "world/data.json" },
    }, "*");
    expect(sourceB.postMessage).not.toHaveBeenCalled();
  });

  it("removes subscriptions and clears empty sources", () => {
    const registry = new EventSubscriptionRegistry();
    const source = createSource();
    registry.subscribe(source, "a", "file:update", { path: "world/data.json" });
    registry.unsubscribe(source, "a");
    registry.dispatchFileUpdate({ path: "world/data.json", eventType: "change" });
    expect(source.postMessage).not.toHaveBeenCalled();
  });

  it("rejects unsupported events, invalid paths, and excessive subscriptions", () => {
    const registry = new EventSubscriptionRegistry();
    const source = createSource();
    expect(registry.subscribe(source, "a", "session:update", { path: "x.json" })).toBe(false);
    expect(registry.subscribe(source, "a", "file:update", { path: "../x.json" })).toBe(false);

    for (let index = 0; index < MAX_EVENT_SUBSCRIPTIONS_PER_SOURCE; index += 1) {
      expect(
        registry.subscribe(source, `s${index}`, "file:update", { path: `data/${index}.json` }),
      ).toBe(true);
    }
    expect(registry.subscribe(source, "overflow", "file:update", { path: "overflow.json" }))
      .toBe(false);
  });

  it("accepts navigate subscriptions only without a filter", () => {
    const registry = new EventSubscriptionRegistry();
    const source = createSource();
    expect(registry.subscribe(source, "a", "navigate", undefined)).toBe(true);
    expect(registry.subscribe(source, "b", "navigate", null)).toBe(true);
    expect(registry.subscribe(source, "c", "navigate", {})).toBe(false);
    expect(registry.subscribe(source, "d", "navigate", { kind: "file" })).toBe(false);
  });

  it("counts navigate and file:update subscriptions against the same per-source limit", () => {
    const registry = new EventSubscriptionRegistry();
    const source = createSource();
    for (let index = 0; index < MAX_EVENT_SUBSCRIPTIONS_PER_SOURCE; index += 1) {
      registry.subscribe(source, `n${index}`, "navigate", undefined);
    }
    expect(registry.subscribe(source, "overflow", "file:update", { path: "overflow.json" }))
      .toBe(false);
  });

  it("replays the current navigate state on subscribe", () => {
    const registry = new EventSubscriptionRegistry();
    const source = createSource();
    registry.setNavigateCurrent({ kind: "file", path: "todo/事务簿.html" });

    registry.subscribe(source, "a", "navigate", undefined);

    expect(source.postMessage).toHaveBeenCalledWith({
      type: "spherse:event",
      event: "navigate",
      subscriptionId: "a",
      payload: { kind: "file", path: "todo/事务簿.html" },
    }, "*");
  });

  it("does not replay before a navigate state exists", () => {
    const registry = new EventSubscriptionRegistry();
    const source = createSource();
    registry.subscribe(source, "a", "navigate", undefined);
    expect(source.postMessage).not.toHaveBeenCalled();
  });

  it("broadcasts navigate state changes to navigate subscribers only", () => {
    const registry = new EventSubscriptionRegistry();
    const navigateSource = createSource();
    const fileSource = createSource();
    registry.subscribe(navigateSource, "n", "navigate", undefined);
    registry.subscribe(fileSource, "f", "file:update", { path: "world/data.json" });

    registry.setNavigateCurrent({ kind: "welcome" });

    expect(navigateSource.postMessage).toHaveBeenCalledWith({
      type: "spherse:event",
      event: "navigate",
      subscriptionId: "n",
      payload: { kind: "welcome" },
    }, "*");
    expect(fileSource.postMessage).not.toHaveBeenCalled();
  });

  it("skips identical navigate states and stops after unsubscribe", () => {
    const registry = new EventSubscriptionRegistry();
    const source = createSource();
    registry.subscribe(source, "a", "navigate", undefined);

    registry.setNavigateCurrent({ kind: "chat", sessionId: "s1" });
    registry.setNavigateCurrent({ kind: "chat", sessionId: "s1" });
    expect(source.postMessage).toHaveBeenCalledTimes(1);

    registry.unsubscribe(source, "a");
    registry.setNavigateCurrent({ kind: "welcome" });
    expect(source.postMessage).toHaveBeenCalledTimes(1);
  });

  it("clear resets subscriptions and the current navigate state", () => {
    const registry = new EventSubscriptionRegistry();
    const source = createSource();
    registry.setNavigateCurrent({ kind: "welcome" });
    registry.subscribe(source, "a", "navigate", undefined);
    expect(source.postMessage).toHaveBeenCalledTimes(1);

    registry.clear();

    registry.setNavigateCurrent({ kind: "file", path: "x.html" });
    expect(source.postMessage).toHaveBeenCalledTimes(1);
    expect(registry.subscribe(source, "b", "navigate", undefined)).toBe(true);
    expect(source.postMessage).toHaveBeenCalledWith({
      type: "spherse:event",
      event: "navigate",
      subscriptionId: "b",
      payload: { kind: "file", path: "x.html" },
    }, "*");
  });

  it("setNavigateCurrent(null) clears the replay state without broadcasting", () => {
    const registry = new EventSubscriptionRegistry();
    const source = createSource();
    registry.setNavigateCurrent({ kind: "welcome" });

    registry.setNavigateCurrent(null);
    registry.subscribe(source, "a", "navigate", undefined);

    expect(source.postMessage).not.toHaveBeenCalled();
  });

  it("supports file:update prefix matching on segment boundaries and blocks .spherse on path and prefix", () => {
    const registry = new EventSubscriptionRegistry();
    const source = createSource();

    expect(registry.subscribe(source, "bad-path", "file:update", { path: ".Spherse/project.yaml" })).toBe(false);
    expect(registry.subscribe(source, "bad-prefix", "file:update", { prefix: ".spherse/agents" })).toBe(false);
    expect(registry.subscribe(source, "ambiguous", "file:update", { path: "a.md", prefix: "a" })).toBe(false);

    expect(registry.subscribe(source, "dir", "file:update", { prefix: "notes/" })).toBe(true);
    expect(registry.subscribe(source, "root", "file:update", { prefix: "" })).toBe(true);

    registry.dispatchFileUpdate({ eventType: "change", path: "notes/a.md" });
    registry.dispatchFileUpdate({ eventType: "change", path: "notes-archive/b.md" });
    registry.dispatchFileUpdate({ eventType: "change", path: ".spherse/theme.css" });

    expect(source.postMessage).toHaveBeenCalledTimes(3);
    expect(source.postMessage).toHaveBeenNthCalledWith(
      1,
      { type: "spherse:event", event: "file:update", subscriptionId: "dir", payload: { path: "notes/a.md" } },
      "*",
    );
    expect(source.postMessage).toHaveBeenNthCalledWith(
      2,
      { type: "spherse:event", event: "file:update", subscriptionId: "root", payload: { path: "notes/a.md" } },
      "*",
    );
    expect(source.postMessage).toHaveBeenNthCalledWith(
      3,
      { type: "spherse:event", event: "file:update", subscriptionId: "root", payload: { path: "notes-archive/b.md" } },
      "*",
    );
  });

  it("replays sticky host:change with per-frame container and deduplicates unchanged snapshots", () => {
    const registry = new EventSubscriptionRegistry();
    const homeFrame = createSource();
    const sideFrame = createSource();
    const base = {
      surface: "desktop" as const,
      viewport: "wide" as const,
      locale: "zh-CN",
      colorScheme: "light" as const,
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

    registry.setHostBase(base);
    expect(registry.subscribe(homeFrame, "h1", "host:change", undefined, "*", "home")).toBe(true);
    expect(registry.subscribe(sideFrame, "s1", "host:change", undefined, "*", "side-panel")).toBe(true);

    expect(homeFrame.postMessage).toHaveBeenCalledWith(
      { type: "spherse:event", event: "host:change", subscriptionId: "h1", payload: { ...base, container: "home" } },
      "*",
    );
    expect(sideFrame.postMessage).toHaveBeenCalledWith(
      { type: "spherse:event", event: "host:change", subscriptionId: "s1", payload: { ...base, container: "side-panel" } },
      "*",
    );

    registry.setHostBase({ ...base, capabilities: { ...base.capabilities } });
    expect(homeFrame.postMessage).toHaveBeenCalledTimes(1);

    registry.setHostBase({ ...base, colorScheme: "dark" });
    expect(homeFrame.postMessage).toHaveBeenCalledTimes(2);
    expect(homeFrame.postMessage).toHaveBeenLastCalledWith(
      {
        type: "spherse:event",
        event: "host:change",
        subscriptionId: "h1",
        payload: { ...base, colorScheme: "dark", container: "home" },
      },
      "*",
    );
  });

  it("dispatches session:update and agent:update events", () => {
    const registry = new EventSubscriptionRegistry();
    const source = createSource();
    expect(registry.subscribe(source, "s1", "session:update", undefined)).toBe(true);
    expect(registry.subscribe(source, "a1", "agent:update", undefined)).toBe(true);

    registry.dispatchSessionUpdate({ agentId: "ag1", sessionId: "se1", action: "created" });
    registry.dispatchAgentUpdate({ agentId: "ag1", action: "updated" });

    expect(source.postMessage).toHaveBeenNthCalledWith(
      1,
      {
        type: "spherse:event",
        event: "session:update",
        subscriptionId: "s1",
        payload: { agentId: "ag1", sessionId: "se1", action: "created" },
      },
      "*",
    );
    expect(source.postMessage).toHaveBeenNthCalledWith(
      2,
      {
        type: "spherse:event",
        event: "agent:update",
        subscriptionId: "a1",
        payload: { agentId: "ag1", action: "updated" },
      },
      "*",
    );
  });
});
