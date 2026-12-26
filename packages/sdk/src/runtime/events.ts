/* eslint-disable no-redeclare */
import { SDK_VERSION } from "../meta.js";
import type {
  AgentUpdateEvent,
  FileUpdateEvent,
  FileUpdateFilter,
  HostChangeEvent,
  NavigateEvent,
  SessionUpdateEvent,
} from "../types.js";
import { getFetchProxyBaseDir } from "./fetch-proxy.js";
import { applyHostUpdate } from "./host.js";

export type {
  AgentUpdateEvent,
  FileUpdateEvent,
  FileUpdateFilter,
  HostChangeEvent,
  NavigateEvent,
  SessionUpdateEvent,
};

interface FileUpdatePathSubscription {
  event: "file:update";
  filter: { path: string };
  handler: (payload: FileUpdateEvent) => void | Promise<void>;
}

interface FileUpdatePrefixSubscription {
  event: "file:update";
  filter: { prefix: string };
  handler: (payload: FileUpdateEvent) => void | Promise<void>;
}

interface NavigateSubscription {
  event: "navigate";
  handler: (payload: NavigateEvent) => void | Promise<void>;
}

interface HostChangeSubscription {
  event: "host:change";
  handler: (payload: HostChangeEvent) => void | Promise<void>;
}

interface SessionUpdateSubscription {
  event: "session:update";
  handler: (payload: SessionUpdateEvent) => void | Promise<void>;
}

interface AgentUpdateSubscription {
  event: "agent:update";
  handler: (payload: AgentUpdateEvent) => void | Promise<void>;
}

type Subscription =
  | FileUpdatePathSubscription
  | FileUpdatePrefixSubscription
  | NavigateSubscription
  | HostChangeSubscription
  | SessionUpdateSubscription
  | AgentUpdateSubscription;

type EventMessage =
  | {
      type: "spherse:event";
      event: "file:update";
      subscriptionId: string;
      payload: FileUpdateEvent;
    }
  | {
      type: "spherse:event";
      event: "navigate";
      subscriptionId: string;
      payload: NavigateEvent;
    }
  | {
      type: "spherse:event";
      event: "host:change";
      subscriptionId: string;
      payload: HostChangeEvent;
    }
  | {
      type: "spherse:event";
      event: "session:update";
      subscriptionId: string;
      payload: SessionUpdateEvent;
    }
  | {
      type: "spherse:event";
      event: "agent:update";
      subscriptionId: string;
      payload: AgentUpdateEvent;
    };

const subscriptions = new Map<string, Subscription>();

function isProtectedMetaSegments(segments: readonly string[]): boolean {
  return segments.length > 0 && segments[0].toLowerCase() === ".spherse";
}

function decodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    if (decoded.includes("/") || decoded.includes("\\")) return null;
    return decoded;
  } catch {
    return null;
  }
}

function extractBaseDirSegments(baseUri: string): string[] | null {
  if (baseUri === "about:srcdoc") {
    const proxyBaseDir = getFetchProxyBaseDir();
    if (proxyBaseDir === null) return null;
    const normalized = proxyBaseDir.replace(/\\/g, "/");
    const stack: string[] = [];
    for (const seg of normalized.split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") {
        if (stack.length === 0) return null;
        stack.pop();
        continue;
      }
      stack.push(seg);
    }
    return stack;
  }

  let parsed: URL;
  try {
    parsed = new URL(baseUri);
  } catch {
    return null;
  }

  const pathname = parsed.pathname;
  const rawSegments = pathname.split("/").filter(Boolean);
  let previewIndex = -1;
  for (let i = 0; i + 3 < rawSegments.length; i++) {
    if (
      rawSegments[i] === "api"
      && rawSegments[i + 1] === "projects"
      && rawSegments[i + 2].length > 0
      && rawSegments[i + 3] === "preview"
    ) {
      previewIndex = i + 3;
      break;
    }
  }
  if (previewIndex < 0) return null;

  let projectSegments = rawSegments.slice(previewIndex + 1);
  if (projectSegments[0] === "__ticket") {
    if (projectSegments.length < 2) return null;
    projectSegments = projectSegments.slice(2);
  }

  const isDir = pathname.endsWith("/");
  const dirSegments = isDir ? projectSegments : projectSegments.slice(0, -1);
  const decoded: string[] = [];
  for (const seg of dirSegments) {
    const d = decodeSegment(seg);
    if (d === null || d === "." || d === "..") return null;
    decoded.push(d);
  }
  return decoded;
}

function resolveProjectTarget(
  input: string,
  baseUri: string,
  options: { allowEmpty: boolean },
): string | null {
  if (input.includes("\\") || input.startsWith("/") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(input)) {
    return null;
  }

  const cleanInput = input.split("#", 1)[0].split("?", 1)[0];
  if (cleanInput === "") {
    return options.allowEmpty ? "" : null;
  }

  const isDotRelative =
    cleanInput === "."
    || cleanInput === ".."
    || cleanInput.startsWith("./")
    || cleanInput.startsWith("../");

  const stack: string[] = [];
  if (isDotRelative) {
    const base = extractBaseDirSegments(baseUri);
    if (base === null) return null;
    stack.push(...base);
  }

  for (const rawSeg of cleanInput.split("/")) {
    if (!rawSeg || rawSeg === ".") continue;
    const seg = isDotRelative ? decodeSegment(rawSeg) : rawSeg;
    if (seg === null) return null;
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    if (seg.includes("/") || seg.includes("\\")) return null;
    stack.push(seg);
  }

  if (isProtectedMetaSegments(stack)) return null;
  if (stack.length === 0) return options.allowEmpty ? "" : null;
  return stack.join("/");
}

export function resolveEventPath(input: string, baseUri: string): string | null {
  return resolveProjectTarget(input, baseUri, { allowEmpty: false });
}

export function resolveEventPrefix(input: string, baseUri: string): string | null {
  return resolveProjectTarget(input, baseUri, { allowEmpty: true });
}

function genId(): string {
  return "e" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function postControl(
  type: "spherse:event-subscribe" | "spherse:event-unsubscribe",
  subscriptionId: string,
  subscription?: Subscription,
): void {
  window.parent.postMessage(
    {
      type,
      subscriptionId,
      event: subscription?.event,
      filter: subscription?.event === "file:update" ? subscription.filter : undefined,
      sdk: SDK_VERSION,
    },
    "*",
  );
}

function registerSubscription(subscription: Subscription): () => void {
  const subscriptionId = genId();
  subscriptions.set(subscriptionId, subscription);
  postControl("spherse:event-subscribe", subscriptionId, subscription);

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    subscriptions.delete(subscriptionId);
    postControl("spherse:event-unsubscribe", subscriptionId);
  };
}

export function on(
  event: "file:update",
  filter: FileUpdateFilter,
  handler: (payload: FileUpdateEvent) => void | Promise<void>,
): () => void;
export function on(
  event: "navigate",
  handler: (payload: NavigateEvent) => void | Promise<void>,
): () => void;
export function on(
  event: "host:change",
  handler: (payload: HostChangeEvent) => void | Promise<void>,
): () => void;
export function on(
  event: "session:update",
  handler: (payload: SessionUpdateEvent) => void | Promise<void>,
): () => void;
export function on(
  event: "agent:update",
  handler: (payload: AgentUpdateEvent) => void | Promise<void>,
): () => void;
export function on(
  event: string,
  filterOrHandler: unknown,
  maybeHandler?: unknown,
): () => void {
  if (event === "file:update") {
    const filter = filterOrHandler as { path?: unknown; prefix?: unknown } | null | undefined;
    if (!filter || typeof filter !== "object") {
      throw new Error("spherse:invalid_event_filter");
    }
    const hasPath = filter.path !== undefined;
    const hasPrefix = filter.prefix !== undefined;
    if (hasPath === hasPrefix) {
      throw new Error("spherse:invalid_event_filter");
    }
    if (typeof maybeHandler !== "function") throw new Error("spherse:invalid_event_handler");

    if (hasPath) {
      if (typeof filter.path !== "string" || !filter.path.trim()) {
        throw new Error("spherse:invalid_event_filter");
      }
      const path = resolveEventPath(filter.path, document.baseURI);
      if (!path) throw new Error("spherse:invalid_event_filter");
      return registerSubscription({
        event,
        filter: { path },
        handler: maybeHandler as (payload: FileUpdateEvent) => void | Promise<void>,
      });
    }

    if (typeof filter.prefix !== "string") {
      throw new Error("spherse:invalid_event_filter");
    }
    const prefix = resolveEventPrefix(filter.prefix, document.baseURI);
    if (prefix === null) throw new Error("spherse:invalid_event_filter");
    return registerSubscription({
      event,
      filter: { prefix },
      handler: maybeHandler as (payload: FileUpdateEvent) => void | Promise<void>,
    });
  }

  if (
    event === "navigate"
    || event === "host:change"
    || event === "session:update"
    || event === "agent:update"
  ) {
    if (typeof filterOrHandler !== "function") throw new Error("spherse:invalid_event_handler");
    if (event === "navigate") {
      return registerSubscription({
        event,
        handler: filterOrHandler as (payload: NavigateEvent) => void | Promise<void>,
      });
    }
    if (event === "host:change") {
      return registerSubscription({
        event,
        handler: filterOrHandler as (payload: HostChangeEvent) => void | Promise<void>,
      });
    }
    if (event === "session:update") {
      return registerSubscription({
        event,
        handler: filterOrHandler as (payload: SessionUpdateEvent) => void | Promise<void>,
      });
    }
    return registerSubscription({
      event,
      handler: filterOrHandler as (payload: AgentUpdateEvent) => void | Promise<void>,
    });
  }

  throw new Error("spherse:unsupported_event");
}

export function installEventListener(): void {
  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window.parent) return;
    const data = event.data as EventMessage | null;
    if (
      !data
      || data.type !== "spherse:event"
      || (data.event !== "file:update"
        && data.event !== "navigate"
        && data.event !== "host:change"
        && data.event !== "session:update"
        && data.event !== "agent:update")
    ) {
      return;
    }
    const subscription = subscriptions.get(data.subscriptionId);
    if (!subscription) return;
    if (subscription.event !== data.event) return;
    if (data.event === "host:change") {
      applyHostUpdate(data.payload);
    }
    const handler = subscription.handler as (
      payload: FileUpdateEvent | NavigateEvent | HostChangeEvent | SessionUpdateEvent | AgentUpdateEvent,
    ) => void | Promise<void>;
    try {
      void Promise.resolve(handler(data.payload)).catch(() => undefined);
    } catch {
      return;
    }
  });

  window.addEventListener("pagehide", () => {
    for (const [subscriptionId] of subscriptions) {
      postControl("spherse:event-unsubscribe", subscriptionId);
    }
    subscriptions.clear();
  });
}

export const events = { on };
