export const SW_PREVIEW_REQUEST_TYPE = "spherse:sw-preview-request" as const;
export const SW_PREVIEW_TIMEOUT_MS = 25_000;

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

export type SwPreviewRequestType = typeof SW_PREVIEW_REQUEST_TYPE;

export interface SwPreviewRequestOptions {
  readonly range?: string | null;
  readonly ifNoneMatch?: string | null;
  readonly urlEncoded?: boolean;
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
}

function unavailableResponse(status = 503, message = "Preview gateway temporarily unavailable"): Response {
  return new Response(message, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function isTopLevelWindowClient(client: SwWindowClient | undefined): client is SwWindowClient {
  if (!client) return false;
  if (client.type !== undefined && client.type !== "window") return false;
  if (client.frameType === "nested") return false;
  return true;
}

function clientPriority(client: SwWindowClient): number {
  if (client.focused) return 2;
  if (client.visibilityState === "visible") return 1;
  return 0;
}

async function resolveCandidateClients(
  clients: SwClientsLike,
  clientId: string,
): Promise<SwWindowClient[]> {
  const candidates: SwWindowClient[] = [];
  const seen = new Set<string>();
  if (clientId) {
    try {
      const direct = await clients.get(clientId);
      if (isTopLevelWindowClient(direct)) {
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
      .filter((client) => isTopLevelWindowClient(client) && !seen.has(client.id))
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
  if (signal?.aborted) {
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
  const { signal, timeoutMs = SW_PREVIEW_TIMEOUT_MS } = forwardOptions;
  if (signal?.aborted) {
    return unavailableResponse();
  }
  const candidates = await resolveCandidateClients(clients, clientId);
  if (candidates.length === 0) {
    return unavailableResponse();
  }

  const message: SwPreviewRequestMessage = {
    type: SW_PREVIEW_REQUEST_TYPE,
    projectId: request.projectId,
    rawRelPath: request.rawRelPath,
    options: request.options,
  };

  for (const candidate of candidates) {
    if (signal?.aborted) {
      return unavailableResponse();
    }
    const res = await requestClientPreview(candidate, message, timeoutMs, signal);
    if (!res) {
      return unavailableResponse();
    }
    if (res.ok) {
      const body = NULL_BODY_STATUSES.has(res.status) ? null : res.body;
      return new Response(body, { status: res.status, headers: res.headers });
    }
    if (res.retryable) {
      continue;
    }
    return unavailableResponse(res.status, res.message);
  }

  return unavailableResponse();
}
