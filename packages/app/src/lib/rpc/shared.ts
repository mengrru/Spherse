import { RpcClient, type RpcTransport } from "@spherse/rpc";
import { RpcWsTransport } from "./ws-transport";

type RpcAccessTokenGetter = () => string | null | Promise<string | null | undefined>;

interface GetSharedRpcClientOptions {
  authority?: "bridge" | "default";
}

interface SharedEntry {
  client: RpcClient;
  wsTransport: RpcWsTransport | null;
  local: boolean;
  getAccessToken: RpcAccessTokenGetter;
  authority: "bridge" | "default";
  lastResolvedToken: string | null | undefined;
}

const shared = new Map<string, SharedEntry>();

let localTransportFactory: (() => RpcTransport) | null = null;

export function setLocalRuntimeTransportFactory(factory: (() => RpcTransport) | null): void {
  localTransportFactory = factory;
}

export function isLocalRuntimeBaseUrl(baseUrl: string): boolean {
  return localTransportFactory !== null && baseUrl !== "" && baseUrl === window.location.origin;
}

export function localAssetPrefix(baseUrl: string): string {
  return isLocalRuntimeBaseUrl(baseUrl) ? import.meta.env.BASE_URL : "";
}

function normalizedAssetBase(): string {
  const base = import.meta.env.BASE_URL;
  if (!base || base === "./" || base === "/") return "";
  return base.endsWith("/") ? base : `${base}/`;
}

export function resolveResourcePath(baseUrl: string, path: string): string {
  if (isLocalRuntimeBaseUrl(baseUrl)) {
    const base = normalizedAssetBase();
    if (base === "") return path;
    return path.startsWith("/") ? `${base}${path.slice(1)}` : `${base}${path}`;
  }
  return `${baseUrl}${path}`;
}

export function getSharedRpcClient(
  baseUrl: string,
  accessToken: RpcAccessTokenGetter,
  options?: GetSharedRpcClientOptions,
): RpcClient {
  const key = baseUrl;
  const authority = options?.authority ?? "default";
  const existing = shared.get(key);
  if (existing) {
    if (!existing.local && (authority === "bridge" || existing.authority !== "bridge")) {
      existing.getAccessToken = accessToken;
      existing.authority = authority;
    }
    return existing.client;
  }
  const local = isLocalRuntimeBaseUrl(baseUrl);
  const entry: SharedEntry = {
    client: undefined as unknown as RpcClient,
    wsTransport: null,
    local,
    getAccessToken: accessToken,
    authority,
    lastResolvedToken: undefined,
  };
  let transport: RpcTransport;
  if (local) {
    transport = localTransportFactory!();
  } else {
    const wsTransport = new RpcWsTransport({
      baseUrl: () => baseUrl,
      accessToken: async () => {
        const token = (await entry.getAccessToken()) ?? null;
        entry.lastResolvedToken = token;
        return token;
      },
    });
    entry.wsTransport = wsTransport;
    transport = wsTransport;
  }
  const client = new RpcClient(transport);
  entry.client = client;
  shared.set(key, entry);
  void client.connect().catch(() => {});
  return client;
}

export function disposeSharedRpcClient(baseUrl: string): void {
  const entry = shared.get(baseUrl);
  if (!entry || entry.local) return;
  shared.delete(baseUrl);
  entry.client.dispose();
}

export function disposeOtherSharedRpcClients(keepBaseUrl: string): void {
  for (const [key, entry] of [...shared.entries()]) {
    if ((keepBaseUrl !== "" && key === keepBaseUrl) || entry.local) continue;
    shared.delete(key);
    entry.client.dispose();
  }
}

export function reconnectSharedRpcClientIfNeeded(
  baseUrl: string,
  nextToken: string | null,
): void {
  const entry = shared.get(baseUrl);
  if (!entry || entry.local) return;
  const tokenChanged =
    entry.lastResolvedToken !== undefined && entry.lastResolvedToken !== nextToken;
  const waitingOrFailed = entry.wsTransport?.isWaitingBackoffOrFailed() ?? false;
  if (!tokenChanged && !waitingOrFailed) return;
  void entry.client.reconnect().catch(() => {});
}

export function createEphemeralRpcClient(
  baseUrl: string,
  accessToken: string | null,
): RpcClient {
  const transport = new RpcWsTransport({
    baseUrl: () => baseUrl,
    accessToken: () => accessToken,
    maxRetries: 0,
  });
  const client = new RpcClient(transport);
  void client.connect().catch(() => {});
  return client;
}

export function disposeSharedRpcClients(): void {
  for (const entry of shared.values()) entry.client.dispose();
  shared.clear();
}
