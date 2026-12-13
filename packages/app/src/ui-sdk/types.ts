import type { NavigateFunction } from "react-router";
import type { SdkContainer } from "@spherse/sdk";
import type { ApiClient } from "../lib/api";
import type { FeatureEnv } from "../lib/feature-registry";
import type { HostBridge } from "../lib/host-bridge";

export interface ActionContext {
  navigate: NavigateFunction;
  projectId: string;
  client: ApiClient | null;
  source?: MessageEventSource | null;
  targetOrigin?: string;
  requestId?: string;
  container?: SdkContainer;
  featureEnv: FeatureEnv;
  openExternal: (url: string) => Promise<void>;
  saveBlob?: HostBridge["saveBlob"];
  hostBridge?: HostBridge;
}

export type ActionHandler<P = Record<string, unknown>> = (
  params: P,
  ctx: ActionContext,
) => void | Promise<void>;
