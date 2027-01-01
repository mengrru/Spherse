export const SW_PREVIEW_REQUEST_TYPE = "spherse:sw-preview-request" as const;

const SW_PREVIEW_TIMEOUT_MS = 25_000;
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

export type SwPreviewRequestType = typeof SW_PREVIEW_REQUEST_TYPE;

export interface SwPreviewRequestOptions {
  readonly range?: string | null;
  readonly ifNoneMatch?: string | null;
  readonly urlEncoded?: boolean;
  readonly head?: boolean;
}

export interface SwPreviewRequestMessage {
  readonly type: SwPreviewRequestType;
  readonly projectId: string;
  readonly rawRelPath: string;
  readonly options: SwPreviewRequestOptions;
}

export type SwPreviewResponseMessage =
  | {
      readonly ok: true;
      readonly status: number;
      readonly headers: Record<string, string>;
      readonly body: ArrayBuffer;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly message: string;
      readonly retryable?: boolean;
    };

export interface SwWindowClient {
  readonly id: string;
  readonly url?: string;
  readonly type?: string;
  readonly frameType?: string;
  readonly focused?: boolean;
  readonly visibilityState?: string;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

export interface SwClientsLike {
  get(id: string): Promise<SwWindowClient | undefined>;
  matchAll(options?: {
    type?: "window" | "worker" | "sharedworker" | "all";
    includeUncontrolled?: boolean;
  }): Promise<readonly SwWindowClient[]>;
}

export interface ForwardPreviewOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly scopeUrl?: string;
}

function isValidHttpStatus(status: unknown): status is number {
  return typeof status === "number" && Number.isInteger(status) && status >= 200 && status <= 599;
}

function unavailableResponse(
  status = 503,
  message = "Preview gateway temporarily unavailable",
  head = false,
): Response {
  const safeStatus = isValidHttpStatus(status) ? status : 503;
  return new Response(head ? null : message, {
    status: safeStatus,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function normalizeScopeUrl(scopeUrl?: string): string | null {
  if (!scopeUrl) return null;
  return scopeUrl.endsWith("/") ? scopeUrl : `${scopeUrl}/`;
}

function isClientInScope(client: SwWindowClient, normalizedScope: string | null): boolean {
  if (!normalizedScope || client.url === undefined) return true;
  if (client.url.startsWith(normalizedScope)) return true;
  const bare = normalizedScope.slice(0, -1);
  return (
    client.url === bare ||
    client.url.startsWith(`${bare}?`) ||
    client.url.startsWith(`${bare}#`)
  );
}

function isTopLevelWindowClient(
  client: SwWindowClient | undefined,
  normalizedScope: string | null,
): client is SwWindowClient {
  if (!client) return false;
  if (client.type !== undefined && client.type !== "window") return false;
  if (client.frameType === "nested") return false;
  return isClientInScope(client, normalizedScope);
}

function clientPriority(client: SwWindowClient): number {
  if (client.focused) return 2;
  if (client.visibilityState === "visible") return 1;
  return 0;
}

async function resolveCandidateClients(
  clients: SwClientsLike,
  clientId: string,
  scopeUrl?: string,
): Promise<SwWindowClient[]> {
  const normalizedScope = normalizeScopeUrl(scopeUrl);
  const candidates: SwWindowClient[] = [];
  const seen = new Set<string>();
  if (clientId) {
    try {
      const direct = await clients.get(clientId);
      if (isTopLevelWindowClient(direct, normalizedScope)) {
        candidates.push(direct);
        seen.add(direct.id);
      }
    } catch {
      void 0;
    }
  }
  try {
    const all = await clients.matchAll({ type: "window", includeUncontrolled: true });
    const rest = all
      .filter((client) => isTopLevelWindowClient(client, normalizedScope) && !seen.has(client.id))
      .sort((a, b) => clientPriority(b) - clientPriority(a));
    for (const client of rest) {
      candidates.push(client);
      seen.add(client.id);
    }
  } catch {
    void 0;
  }
  return candidates;
}

function requestClientPreview(
  client: SwWindowClient,
  message: SwPreviewRequestMessage,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<SwPreviewResponseMessage | null> {
  if (signal?.aborted || timeoutMs <= 0) {
    return Promise.resolve(null);
  }
  return new Promise<SwPreviewResponseMessage | null>((resolve) => {
    const channel = new MessageChannel();
    let settled = false;
    const finish = (result: SwPreviewResponseMessage | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      channel.port1.onmessage = null;
      channel.port1.onmessageerror = null;
      try {
        channel.port1.close();
      } catch {
        void 0;
      }
      resolve(result);
    };
    const onAbort = () => finish(null);
    const timer = setTimeout(() => finish(null), timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });

    channel.port1.onmessage = (ev: MessageEvent) => {
      const data = ev.data as SwPreviewResponseMessage | null;
      if (!data || typeof data.ok !== "boolean") {
        finish(null);
        return;
      }
      finish(data);
    };
    channel.port1.onmessageerror = () => finish(null);

    try {
      client.postMessage(message, [channel.port2]);
    } catch {
      try {
        channel.port2.close();
      } catch {
        void 0;
      }
      finish({ ok: false, status: 503, message: "Preview gateway client unreachable", retryable: true });
    }
  });
}

export async function forwardPreviewRequestToClient(
  clients: SwClientsLike,
  clientId: string,
  request: {
    readonly projectId: string;
    readonly rawRelPath: string;
    readonly options: SwPreviewRequestOptions;
  },
  forwardOptions: ForwardPreviewOptions = {},
): Promise<Response> {
  const { signal, timeoutMs = SW_PREVIEW_TIMEOUT_MS, scopeUrl } = forwardOptions;
  const isHead = request.options.head === true;
  if (signal?.aborted) {
    return unavailableResponse(503, undefined, isHead);
  }
  const deadline = Date.now() + timeoutMs;
  const candidates = await resolveCandidateClients(clients, clientId, scopeUrl);
  if (candidates.length === 0) {
    return unavailableResponse(503, undefined, isHead);
  }

  const message: SwPreviewRequestMessage = {
    type: SW_PREVIEW_REQUEST_TYPE,
    projectId: request.projectId,
    rawRelPath: request.rawRelPath,
    options: request.options,
  };

  for (const candidate of candidates) {
    if (signal?.aborted) {
      return unavailableResponse(503, undefined, isHead);
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      return unavailableResponse(503, undefined, isHead);
    }
    const res = await requestClientPreview(candidate, message, remainingMs, signal);
    if (!res) {
      return unavailableResponse(503, undefined, isHead);
    }
    if (res.ok) {
      if (!isValidHttpStatus(res.status)) {
        return unavailableResponse(503, undefined, isHead);
      }
      const body = isHead || NULL_BODY_STATUSES.has(res.status) ? null : res.body;
      return new Response(body, { status: res.status, headers: res.headers });
    }
    if (res.retryable) {
      continue;
    }
    return unavailableResponse(res.status, res.message, isHead);
  }

  return unavailableResponse(503, undefined, isHead);
}
