import type { Context } from "../cordis.js";
import type { ModelsHandle } from "../services/models/models-service.js";
import { createAgentHost } from "./create-agent-host.js";

export type HostContext = Context;

export const HostServiceKey = {
  rpcMethods: "spherse/rpc-methods",
  hub: "spherse/hub",
} as const;

export { createAgentHost };
export type { ModelsHandle };
