import type { NavigateFunction } from "react-router";
import type { ApiClient } from "../lib/api";
import type { FeatureEnv } from "../lib/feature-registry";

export interface ActionContext {
  navigate: NavigateFunction;
  projectId: string;
  client: ApiClient | null;
  source?: MessageEventSource | null;
  targetOrigin?: string;
  requestId?: string;
  featureEnv: FeatureEnv;
  openExternal: (url: string) => Promise<void>;
}

export type ActionHandler<P = Record<string, unknown>> = (
  params: P,
  ctx: ActionContext,
) => void | Promise<void>;
