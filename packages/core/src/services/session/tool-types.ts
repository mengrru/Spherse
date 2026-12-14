import type { Static, TSchema } from "@sinclair/typebox";
import type {
  AgentTool,
  AgentToolResult,
  AgentToolUpdateCallback,
} from "@earendil-works/pi-agent-core";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyAgentTool = AgentTool<any>;

export interface TypeBoxAgentTool<
  TParameters extends TSchema = TSchema,
  TDetails = Record<string, unknown> | undefined,
> extends Omit<AgentTool<TSchema, TDetails>, "parameters" | "prepareArguments" | "execute"> {
  parameters: TParameters;
  prepareArguments?: (args: unknown) => Static<TParameters>;
  execute: (
    toolCallId: string,
    params: Static<TParameters>,
    signal?: AbortSignal,
    onUpdate?: AgentToolUpdateCallback<TDetails>,
  ) => Promise<AgentToolResult<TDetails>>;
}
