import type { Static, TSchema } from "@sinclair/typebox";
import { rpcMethodSchemas, type RpcMethodName } from "@spherse/contracts";
import type { Component, Context, Inject } from "@spherse/core";
import type { RpcConnectionState, RpcHandlerEntry } from "../host/index.js";
import {
  registerChannel,
  registerMethod,
  type BusEmit,
  type ChannelProvider,
  type RpcRegistry,
} from "./registry.js";

export interface ChatStarter {
  startDetachedRun(agentId: string, sessionId: string, content: string): Promise<void>;
}

export interface ProjectGroupConfig {
  rpc: RpcRegistry;
  chat: ChatStarter;
}

export interface AppGroupConfig {
  rpc: RpcRegistry;
}

export interface ChannelConfig {
  rpc: RpcRegistry;
}

export interface RpcMethodSchema {
  readonly params: TSchema;
}

type RpcMethodParams<K extends RpcMethodName> = Static<(typeof rpcMethodSchemas)[K]["params"]>;
type RpcMethodResult<K extends RpcMethodName> = Static<(typeof rpcMethodSchemas)[K]["result"]>;

type RpcMethodBinder<K extends RpcMethodName, C> = (
  ctx: Context,
  config: C,
) => (
  params: RpcMethodParams<K>,
  conn: RpcConnectionState,
) => RpcMethodResult<K> | Promise<RpcMethodResult<K>>;

type RpcMethodBinders<C> = {
  [K in RpcMethodName]?: RpcMethodBinder<K, C>;
};

type BoundMethodFactory<C> = (ctx: Context, config: C) => RpcHandlerEntry["handler"];

export interface RpcGroup<C> extends Component.Object<C> {
  readonly name: string;
  readonly methodSchemas: ReadonlyMap<string, RpcMethodSchema>;
  readonly optional: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyRpcGroup = RpcGroup<any>;

export type ChannelAttach<C> = (ctx: Context, config: C, emit: BusEmit) => () => void;

export interface RpcChannel<C> extends Component.Object<C> {
  readonly name: string;
  readonly channelNames: readonly string[];
  readonly optional: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyRpcChannel = RpcChannel<any>;

interface OptionalFlag {
  optional?: boolean;
}

interface DefineGroupOptions<C> {
  name: string;
  inject?: Inject;
  methods: RpcMethodBinders<C>;
}

interface DefineChannelsOptions<C> {
  name: string;
  inject?: Inject;
  channels: Record<string, ChannelAttach<C>>;
}

interface DefineChannelOptions<C> extends Omit<DefineChannelsOptions<C>, "channels"> {
  channel: string;
  attach: ChannelAttach<C>;
}

const CAPABILITY_SERVICES: ReadonlySet<string> = new Set(["memory", "triggers", "data", "mcp"]);
const CAPABILITY_LIST = [...CAPABILITY_SERVICES].join(", ");

type RpcMountKind = "rpc group" | "rpc bus channel";

function injectNames(inject: Inject | undefined): string[] {
  if (!inject) return [];
  return Array.isArray(inject) ? [...inject] : Object.keys(inject);
}

function assertInjectMatchesOptional(
  kind: RpcMountKind,
  name: string,
  inject: Inject | undefined,
  optional: boolean,
): void {
  const names = injectNames(inject);
  if (optional) {
    if (names.length === 0) {
      throw new Error(
        `optional ${kind} "${name}" must inject a capability service (${CAPABILITY_LIST}); without inject it is always active`,
      );
    }
    const foreign = names.filter((service) => !CAPABILITY_SERVICES.has(service));
    if (foreign.length > 0) {
      throw new Error(
        `optional ${kind} "${name}" may only inject capability services (${CAPABILITY_LIST}); got ${foreign.join(", ")}`,
      );
    }
    return;
  }
  const capabilities = names.filter((service) => CAPABILITY_SERVICES.has(service));
  if (capabilities.length > 0) {
    throw new Error(
      `required ${kind} "${name}" must not inject capability services (${capabilities.join(", ")}): mark it optional, otherwise it stays PENDING while the plugin is absent`,
    );
  }
}

export function assertRpcMountable(component: AnyRpcGroup | AnyRpcChannel): void {
  assertInjectMatchesOptional(
    "channelNames" in component ? "rpc bus channel" : "rpc group",
    component.name,
    component.inject,
    component.optional,
  );
}

function defineGroup<C extends ChannelConfig>(options: DefineGroupOptions<C>, optional: boolean): RpcGroup<C> {
  assertInjectMatchesOptional("rpc group", options.name, options.inject, optional);
  const resolved: Array<{ name: RpcMethodName; params: TSchema; bind: BoundMethodFactory<C> }> = [];
  for (const [name, bind] of Object.entries(options.methods)) {
    if (!Object.hasOwn(rpcMethodSchemas, name)) {
      throw new Error(`rpc group "${options.name}" declared unknown rpc method "${name}"`);
    }
    if (typeof bind !== "function") {
      throw new Error(`rpc group "${options.name}" declared method "${name}" with a non-function binder`);
    }
    const methodName = name as RpcMethodName;
    resolved.push({
      name: methodName,
      params: rpcMethodSchemas[methodName].params,
      bind,
    });
  }
  return {
    name: options.name,
    ...(options.inject ? { inject: options.inject } : {}),
    optional,
    methodSchemas: new Map(resolved.map(({ name, params }) => [name, { params }])),
    apply(ctx: Context, config: C) {
      for (const { name, params, bind } of resolved) {
        registerMethod(ctx, config.rpc, name, {
          params,
          handler: bind(ctx, config),
        });
      }
    },
  };
}

interface DefineProjectGroup {
  (options: DefineGroupOptions<ProjectGroupConfig> & OptionalFlag): RpcGroup<ProjectGroupConfig>;
  <Extra extends object>(
    options: DefineGroupOptions<ProjectGroupConfig & Extra> & OptionalFlag,
  ): RpcGroup<ProjectGroupConfig & Extra>;
}

interface DefineAppGroup {
  (options: DefineGroupOptions<AppGroupConfig>): RpcGroup<AppGroupConfig>;
  <Extra extends object>(options: DefineGroupOptions<AppGroupConfig & Extra>): RpcGroup<AppGroupConfig & Extra>;
}

function defineChannelSet<C extends ChannelConfig>(
  options: DefineChannelsOptions<C>,
  optional: boolean,
): RpcChannel<C> {
  assertInjectMatchesOptional("rpc bus channel", options.name, options.inject, optional);
  const entries = Object.entries(options.channels);
  return {
    name: options.name,
    ...(options.inject ? { inject: options.inject } : {}),
    optional,
    channelNames: entries.map(([channel]) => channel),
    apply(ctx: Context, config: C) {
      for (const [channel, attach] of entries) {
        const provider: ChannelProvider = {
          attach: (emit) => {
            const detach = attach(ctx, config, emit);
            let detached = false;
            return () => {
              if (detached) return;
              detached = true;
              detach();
            };
          },
        };
        registerChannel(ctx, config.rpc, channel, provider);
      }
    },
  };
}

interface DefineChannels {
  (options: DefineChannelsOptions<ChannelConfig> & OptionalFlag): RpcChannel<ChannelConfig>;
  <Extra extends object>(
    options: DefineChannelsOptions<ChannelConfig & Extra> & OptionalFlag,
  ): RpcChannel<ChannelConfig & Extra>;
}

interface DefineChannel {
  (options: DefineChannelOptions<ChannelConfig> & OptionalFlag): RpcChannel<ChannelConfig>;
  <Extra extends object>(
    options: DefineChannelOptions<ChannelConfig & Extra> & OptionalFlag,
  ): RpcChannel<ChannelConfig & Extra>;
}

export const defineProjectGroup: DefineProjectGroup = <C extends ProjectGroupConfig>(
  options: DefineGroupOptions<C> & OptionalFlag,
) => defineGroup(options, options.optional === true);

export const defineAppGroup: DefineAppGroup = <C extends AppGroupConfig>(options: DefineGroupOptions<C>) =>
  defineGroup(options, false);

export const defineChannels: DefineChannels = <C extends ChannelConfig>(
  options: DefineChannelsOptions<C> & OptionalFlag,
) => defineChannelSet(options, options.optional === true);

export const defineChannel: DefineChannel = <C extends ChannelConfig>(
  options: DefineChannelOptions<C> & OptionalFlag,
) => {
  const { channel, attach, ...rest } = options;
  return defineChannelSet({ ...rest, channels: { [channel]: attach } }, options.optional === true);
};

export function projectMethodIndex(groups: ReadonlyArray<AnyRpcGroup>): Map<string, RpcMethodSchema> {
  const index = new Map<string, RpcMethodSchema>();
  for (const group of groups) {
    for (const [name, schema] of group.methodSchemas) {
      if (index.has(name)) {
        throw new Error(`Duplicate rpc method: ${name}`);
      }
      index.set(name, schema);
    }
  }
  return index;
}

export function assertDisjointMethodNames(
  appMethods: ReadonlyMap<string, unknown>,
  projectMethods: ReadonlyMap<string, unknown>,
): void {
  const shared = [...projectMethods.keys()].filter((name) => appMethods.has(name));
  if (shared.length > 0) {
    throw new Error(`Rpc methods declared at both app and project level: ${shared.join(", ")}`);
  }
}
