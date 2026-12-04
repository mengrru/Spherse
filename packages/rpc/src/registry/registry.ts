import type { TSchema } from "@sinclair/typebox";
import type { Context } from "@spherse/core";
import type { RpcBusEvent, RpcConnectionState } from "../context.js";

export interface RpcHandlerEntry {
  params: TSchema;
  handler(params: unknown, conn: RpcConnectionState): unknown;
}

export type BusEmit = (event: RpcBusEvent) => void;

export interface ChannelProvider {
  attach(emit: BusEmit): () => void;
}

export interface RpcRegistry {
  readonly methods: Map<string, RpcHandlerEntry>;
  readonly channels: Map<string, ChannelProvider>;
}

export function createRpcRegistry(): RpcRegistry {
  return { methods: new Map(), channels: new Map() };
}

export function registerMethod(ctx: Context, rpc: RpcRegistry, name: string, entry: RpcHandlerEntry): void {
  if (rpc.methods.has(name)) {
    throw new Error(`Duplicate rpc method: ${name}`);
  }
  ctx.effect(() => () => {
    if (rpc.methods.get(name) === entry) rpc.methods.delete(name);
  });
  rpc.methods.set(name, entry);
}

export function registerChannel(ctx: Context, rpc: RpcRegistry, channel: string, provider: ChannelProvider): void {
  if (rpc.channels.has(channel)) {
    throw new Error(`Duplicate rpc bus channel: ${channel}`);
  }
  ctx.effect(() => () => {
    if (rpc.channels.get(channel) === provider) rpc.channels.delete(channel);
  });
  rpc.channels.set(channel, provider);
}
