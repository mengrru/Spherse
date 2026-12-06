import type { Static, TSchema } from "@sinclair/typebox";
import type {
  AgentTool,
  AgentToolResult,
  AgentToolUpdateCallback,
} from "@earendil-works/pi-agent-core";

export interface TypeBoxAgentTool<
  TParameters extends TSchema = TSchema,
  TDetails = any,
> extends Omit<AgentTool<any, TDetails>, "parameters" | "prepareArguments" | "execute"> {
  parameters: TParameters;
  prepareArguments?: (args: unknown) => Static<TParameters>;
  execute: (
    toolCallId: string,
    params: Static<TParameters>,
    signal?: AbortSignal,
    onUpdate?: AgentToolUpdateCallback<TDetails>,
  ) => Promise<AgentToolResult<TDetails>>;
}
