import type { AgentUpdatedEvent, SessionUpdatedEvent } from "@spherse/contracts";
import type { SdkHostInfo } from "@spherse/sdk";

export type EventSourceWindow = Pick<WindowProxy, "postMessage">;

export interface EventControlMessage {
  type: "spherse:event-subscribe" | "spherse:event-unsubscribe";
  subscriptionId: string;
  event?: string;
  filter?: unknown;
}

export type FileUpdateSubscription =
  | {
      event: "file:update";
      path: string;
    }
  | {
      event: "file:update";
      prefix: string;
    };

export type SdkNavigateEvent =
  | { kind: "welcome" }
  | { kind: "chat"; sessionId: string }
  | { kind: "file"; path: string }
  | { kind: "browser"; url: string };

export interface NavigateSubscription {
  event: "navigate";
}

export interface HostChangeSubscription {
  event: "host:change";
}

export interface SessionUpdateSubscription {
  event: "session:update";
}

export interface AgentUpdateSubscription {
  event: "agent:update";
}

export type EventSubscription =
  | FileUpdateSubscription
  | NavigateSubscription
  | HostChangeSubscription
  | SessionUpdateSubscription
  | AgentUpdateSubscription;

export interface FileUpdatePushMessage {
  type: "spherse:event";
  event: "file:update";
  subscriptionId: string;
  payload: {
    path: string;
  };
}

export interface NavigatePushMessage {
  type: "spherse:event";
  event: "navigate";
  subscriptionId: string;
  payload: SdkNavigateEvent;
}

export interface HostChangePushMessage {
  type: "spherse:event";
  event: "host:change";
  subscriptionId: string;
  payload: SdkHostInfo;
}

export interface SessionUpdatePushMessage {
  type: "spherse:event";
  event: "session:update";
  subscriptionId: string;
  payload: SessionUpdatedEvent;
}

export interface AgentUpdatePushMessage {
  type: "spherse:event";
  event: "agent:update";
  subscriptionId: string;
  payload: AgentUpdatedEvent;
}
