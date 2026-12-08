import type { FsWatchChangeEvent } from "@spherse/contracts";
import { normalizeEventPath } from "./file-update";
import type {
  EventSourceWindow,
  EventSubscription,
  FileUpdatePushMessage,
  NavigatePushMessage,
  SdkNavigateEvent,
} from "./types";

export const MAX_EVENT_SUBSCRIPTIONS_PER_SOURCE = 100;

interface SourceEntry {
  targetOrigin: string;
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

export class EventSubscriptionRegistry {
  private readonly bySource = new Map<EventSourceWindow, SourceEntry>();
  private isSourceActive?: (source: EventSourceWindow) => boolean;
  private currentNavigate: SdkNavigateEvent | null = null;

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
  ): boolean {
    if (!subscriptionId) return false;

    let subscription: EventSubscription;
    if (event === "file:update") {
      const pathValue = (filter as { path?: unknown } | null | undefined)?.path;
      if (typeof pathValue !== "string") return false;
      const path = normalizeEventPath(pathValue);
      if (!path) return false;
      subscription = { event, path };
    } else if (event === "navigate") {
      if (filter !== undefined && filter !== null) return false;
      subscription = { event };
    } else {
      return false;
    }

    let entry = this.bySource.get(source);
    if (!entry) {
      entry = { targetOrigin, subscriptions: new Map() };
      this.bySource.set(source, entry);
    } else {
      entry.targetOrigin = targetOrigin;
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
    if (!path) return;
    this.pruneInactive();
    for (const [source, entry] of this.bySource) {
      for (const [subscriptionId, subscription] of entry.subscriptions) {
        if (subscription.event !== "file:update" || subscription.path !== path) continue;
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

  clear(): void {
    this.bySource.clear();
    this.currentNavigate = null;
  }
}
