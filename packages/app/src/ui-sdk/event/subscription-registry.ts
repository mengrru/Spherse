import type { AgentUpdatedEvent, FsWatchChangeEvent, SessionUpdatedEvent } from "@spherse/contracts";
import type { SdkContainer } from "@spherse/sdk";
import {
  sameHostBaseSnapshot,
  withContainer,
  type HostBaseSnapshot,
} from "../host-snapshot";
import { isProtectedMetaPath, normalizeEventPath, normalizeEventPrefix } from "./file-update";
import type {
  AgentUpdatePushMessage,
  EventSourceWindow,
  EventSubscription,
  FileUpdatePushMessage,
  HostChangePushMessage,
  NavigatePushMessage,
  SdkNavigateEvent,
  SessionUpdatePushMessage,
} from "./types";

export const MAX_EVENT_SUBSCRIPTIONS_PER_SOURCE = 100;

interface SourceEntry {
  targetOrigin: string;
  container: SdkContainer;
  subscriptions: Map<string, EventSubscription>;
}

function sameNavigate(a: SdkNavigateEvent | null, b: SdkNavigateEvent): boolean {
  if (!a || a.kind !== b.kind) return false;
  if (a.kind === "file" && b.kind === "file") return a.path === b.path;
  if (a.kind === "chat" && b.kind === "chat") return a.sessionId === b.sessionId;
  if (a.kind === "browser" && b.kind === "browser") return a.url === b.url;
  return true;
}

function isSourceClosed(source: EventSourceWindow): boolean {
  try {
    return (source as unknown as { closed?: boolean }).closed === true;
  } catch {
    return true;
  }
}

function pushNavigate(
  source: EventSourceWindow,
  targetOrigin: string,
  subscriptionId: string,
  payload: SdkNavigateEvent,
): void {
  const message: NavigatePushMessage = {
    type: "spherse:event",
    event: "navigate",
    subscriptionId,
    payload,
  };
  source.postMessage(message, targetOrigin);
}

function pushHostChange(
  source: EventSourceWindow,
  entry: SourceEntry,
  subscriptionId: string,
  base: HostBaseSnapshot,
): void {
  const message: HostChangePushMessage = {
    type: "spherse:event",
    event: "host:change",
    subscriptionId,
    payload: withContainer(base, entry.container),
  };
  source.postMessage(message, entry.targetOrigin);
}

export class EventSubscriptionRegistry {
  private readonly bySource = new Map<EventSourceWindow, SourceEntry>();
  private isSourceActive?: (source: EventSourceWindow) => boolean;
  private currentNavigate: SdkNavigateEvent | null = null;
  private currentHostBase: HostBaseSnapshot | null = null;

  constructor(options?: { isSourceActive?: (source: EventSourceWindow) => boolean }) {
    this.isSourceActive = options?.isSourceActive;
  }

  setSourceValidator(validator: ((source: EventSourceWindow) => boolean) | undefined): void {
    this.isSourceActive = validator;
  }

  private pruneInactive(): void {
    for (const source of [...this.bySource.keys()]) {
      if (isSourceClosed(source) || (this.isSourceActive && !this.isSourceActive(source))) {
        this.bySource.delete(source);
      }
    }
  }

  subscribe(
    source: EventSourceWindow,
    subscriptionId: string,
    event: string,
    filter: unknown,
    targetOrigin = "*",
    container: SdkContainer = "content-preview",
  ): boolean {
    if (!subscriptionId) return false;

    let subscription: EventSubscription;
    if (event === "file:update") {
      const f = filter as { path?: unknown; prefix?: unknown } | null | undefined;
      if (!f || typeof f !== "object") return false;
      const hasPath = f.path !== undefined;
      const hasPrefix = f.prefix !== undefined;
      if (hasPath === hasPrefix) return false;
      if (hasPath) {
        if (typeof f.path !== "string") return false;
        const path = normalizeEventPath(f.path);
        if (!path) return false;
        subscription = { event, path };
      } else {
        if (typeof f.prefix !== "string") return false;
        const prefix = normalizeEventPrefix(f.prefix);
        if (prefix === null) return false;
        subscription = { event, prefix };
      }
    } else if (
      event === "navigate"
      || event === "host:change"
      || event === "session:update"
      || event === "agent:update"
    ) {
      if (filter !== undefined && filter !== null) return false;
      subscription = { event };
    } else {
      return false;
    }

    let entry = this.bySource.get(source);
    if (!entry) {
      entry = { targetOrigin, container, subscriptions: new Map() };
      this.bySource.set(source, entry);
    } else {
      entry.targetOrigin = targetOrigin;
      entry.container = container;
    }
    if (
      !entry.subscriptions.has(subscriptionId)
      && entry.subscriptions.size >= MAX_EVENT_SUBSCRIPTIONS_PER_SOURCE
    ) {
      return false;
    }
    entry.subscriptions.set(subscriptionId, subscription);
    if (subscription.event === "navigate" && this.currentNavigate) {
      pushNavigate(source, entry.targetOrigin, subscriptionId, this.currentNavigate);
    } else if (subscription.event === "host:change" && this.currentHostBase) {
      pushHostChange(source, entry, subscriptionId, this.currentHostBase);
    }
    return true;
  }

  unsubscribe(source: EventSourceWindow, subscriptionId: string): void {
    const entry = this.bySource.get(source);
    if (!entry) return;
    entry.subscriptions.delete(subscriptionId);
    if (entry.subscriptions.size === 0) this.bySource.delete(source);
  }

  dispatchFileUpdate(payload: FsWatchChangeEvent): void {
    const path = normalizeEventPath(payload.path);
    if (!path || isProtectedMetaPath(path)) return;
    this.pruneInactive();
    for (const [source, entry] of this.bySource) {
      for (const [subscriptionId, subscription] of entry.subscriptions) {
        if (subscription.event !== "file:update") continue;
        const matched =
          "path" in subscription
            ? subscription.path === path
            : subscription.prefix === "" || path === subscription.prefix || path.startsWith(`${subscription.prefix}/`);
        if (!matched) continue;
        const message: FileUpdatePushMessage = {
          type: "spherse:event",
          event: subscription.event,
          subscriptionId,
          payload: { path },
        };
        source.postMessage(message, entry.targetOrigin);
      }
    }
  }

  setNavigateCurrent(payload: SdkNavigateEvent | null): void {
    if (!payload) {
      this.currentNavigate = null;
      return;
    }
    if (sameNavigate(this.currentNavigate, payload)) return;
    this.currentNavigate = payload;
    this.pruneInactive();
    for (const [source, entry] of this.bySource) {
      for (const [subscriptionId, subscription] of entry.subscriptions) {
        if (subscription.event !== "navigate") continue;
        pushNavigate(source, entry.targetOrigin, subscriptionId, payload);
      }
    }
  }

  setHostBase(base: HostBaseSnapshot | null): void {
    if (!base) {
      this.currentHostBase = null;
      return;
    }
    if (sameHostBaseSnapshot(this.currentHostBase, base)) return;
    this.currentHostBase = base;
    this.pruneInactive();
    for (const [source, entry] of this.bySource) {
      for (const [subscriptionId, subscription] of entry.subscriptions) {
        if (subscription.event !== "host:change") continue;
        pushHostChange(source, entry, subscriptionId, base);
      }
    }
  }

  dispatchSessionUpdate(payload: SessionUpdatedEvent): void {
    this.pruneInactive();
    for (const [source, entry] of this.bySource) {
      for (const [subscriptionId, subscription] of entry.subscriptions) {
        if (subscription.event !== "session:update") continue;
        const message: SessionUpdatePushMessage = {
          type: "spherse:event",
          event: "session:update",
          subscriptionId,
          payload,
        };
        source.postMessage(message, entry.targetOrigin);
      }
    }
  }

  dispatchAgentUpdate(payload: AgentUpdatedEvent): void {
    this.pruneInactive();
    for (const [source, entry] of this.bySource) {
      for (const [subscriptionId, subscription] of entry.subscriptions) {
        if (subscription.event !== "agent:update") continue;
        const message: AgentUpdatePushMessage = {
          type: "spherse:event",
          event: "agent:update",
          subscriptionId,
          payload,
        };
        source.postMessage(message, entry.targetOrigin);
      }
    }
  }

  clear(): void {
    this.bySource.clear();
    this.currentNavigate = null;
    this.currentHostBase = null;
  }
}
