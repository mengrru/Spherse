import type { NavigateFunction } from "react-router";
import type { SdkContainer, SpherseRuntime } from "@spherse/sdk";
import type { FeatureEnv } from "../lib/feature-registry";
import type { HostBridge } from "../lib/host-bridge";
import type { ResourceClient } from "../lib/rpc/resource-client";
import type { ProjectRpcClient } from "../lib/rpc/typed";

export interface ActionContext {
  navigate: NavigateFunction;
  projectId: string;
  rpc: ProjectRpcClient | null;
  resources?: ResourceClient | null;
  source?: MessageEventSource | null;
  targetOrigin?: string;
  requestId?: string;
  container?: SdkContainer;
  runtime?: SpherseRuntime | null;
  featureEnv: FeatureEnv;
  openExternal: (url: string) => Promise<void>;
  saveBlob?: HostBridge["saveBlob"];
  hostBridge?: HostBridge;
}

export type ActionHandler<P = Record<string, unknown>> = (
  params: P,
  ctx: ActionContext,
) => void | Promise<void>;
