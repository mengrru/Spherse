import {
  createTypedRpcClient,
  type RpcClient,
  type RpcMethodMap,
  type TypedRpcClient,
} from "@spherse/rpc";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type ProjectRpcMethod = {
  [M in keyof RpcMethodMap]: RpcMethodMap[M]["params"] extends { projectId: string } ? M : never;
}[keyof RpcMethodMap];

export type ProjectRpcParams<M extends ProjectRpcMethod> = DistributiveOmit<
  RpcMethodMap[M]["params"],
  "projectId"
>;

type IsOptionalParams<P> = keyof P extends never
  ? true
  : Record<string, never> extends P
    ? true
    : false;

export interface ProjectRpcClient {
  readonly projectId: string;
  call<M extends ProjectRpcMethod>(
    method: M,
    ...args: IsOptionalParams<ProjectRpcParams<M>> extends true
      ? [params?: ProjectRpcParams<M>]
      : [params: ProjectRpcParams<M>]
  ): Promise<RpcMethodMap[M]["result"]>;
}

export type GlobalRpcClient = Pick<TypedRpcClient, "call">;

export function createProjectRpcClient(
  projectId: string,
  rpcClient: RpcClient,
): ProjectRpcClient {
  const typed = createTypedRpcClient(rpcClient);
  const boundCall = typed.call.bind(typed) as (
    method: string,
    params: Record<string, unknown>,
  ) => Promise<unknown>;
  return {
    projectId,
    call(method, ...args) {
      const rest = (args[0] ?? {}) as Record<string, unknown>;
      return boundCall(method, { ...rest, projectId }) as Promise<never>;
    },
  };
}

export function createGlobalRpcClient(rpcClient: RpcClient): GlobalRpcClient {
  const typed = createTypedRpcClient(rpcClient);
  return {
    call: typed.call.bind(typed) as GlobalRpcClient["call"],
  };
}
