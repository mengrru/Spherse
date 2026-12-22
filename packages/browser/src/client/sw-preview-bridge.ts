import type { OpfsPreviewResponse, ReadOpfsPreviewOptions } from "../sandbox/opfs-preview.js";
import type {
  SwPreviewRequestMessage,
  SwPreviewRequestType,
  SwPreviewResponseMessage,
} from "../sw/preview-channel.js";

const SW_PREVIEW_REQUEST_TYPE: SwPreviewRequestType = "spherse:sw-preview-request";

export type SwPreviewReader = (
  projectId: string,
  relPath: string,
  options?: ReadOpfsPreviewOptions,
) => Promise<OpfsPreviewResponse>;

export interface SwMessageContainerLike {
  readonly controller?: unknown;
  addEventListener(type: "message", listener: (ev: MessageEvent) => void): void;
  removeEventListener(type: "message", listener: (ev: MessageEvent) => void): void;
  startMessages?(): void;
}

export interface SwPreviewBridgeController {
  activate(): void;
  deactivate(): void;
  dispose(): void;
}

type BridgeMode = "booting" | "active" | "inactive" | "disposed";

function isSwPreviewRequest(data: unknown): data is SwPreviewRequestMessage {
  if (!data || typeof data !== "object") return false;
  const candidate = data as Record<string, unknown>;
  return (
    candidate.type === SW_PREVIEW_REQUEST_TYPE &&
    typeof candidate.projectId === "string" &&
    typeof candidate.rawRelPath === "string" &&
    typeof candidate.options === "object" &&
    candidate.options !== null
  );
}

function sendReply(port: MessagePort, payload: SwPreviewResponseMessage, transferBody?: ArrayBuffer): void {
  try {
    if (transferBody && transferBody.byteLength > 0) {
      port.postMessage(payload, [transferBody]);
    } else {
      port.postMessage(payload);
    }
  } catch {
    void 0;
  } finally {
    try {
      port.close();
    } catch {
      void 0;
    }
  }
}

export function createSwPreviewBridge(
  readPreview: SwPreviewReader,
  container?: SwMessageContainerLike | null,
): SwPreviewBridgeController {
  const target: SwMessageContainerLike | null =
    container !== undefined
      ? container
      : typeof navigator !== "undefined" && "serviceWorker" in navigator
        ? (navigator.serviceWorker as SwMessageContainerLike)
        : null;

  let mode: BridgeMode = "booting";
  let bootWaiters: Array<() => void> = [];

  const flushBootWaiters = () => {
    if (bootWaiters.length === 0) return;
    const waiters = bootWaiters;
    bootWaiters = [];
    for (const wake of waiters) wake();
  };

  const waitUntilSettled = (): Promise<void> => {
    if (mode !== "booting") return Promise.resolve();
    return new Promise<void>((resolve) => {
      bootWaiters.push(resolve);
    });
  };

  const handleRequest = async (req: SwPreviewRequestMessage, replyPort: MessagePort): Promise<void> => {
    if (mode === "booting") {
      await waitUntilSettled();
    }
    if (mode !== "active") {
      sendReply(replyPort, {
        ok: false,
        status: 503,
        message: "Preview gateway inactive in this window",
        retryable: true,
      });
      return;
    }
    try {
      const res = await readPreview(req.projectId, req.rawRelPath, req.options);
      sendReply(
        replyPort,
        {
          ok: true,
          status: res.status,
          headers: res.headers,
          body: res.body,
        },
        res.body,
      );
    } catch {
      if (mode !== "active") {
        sendReply(replyPort, {
          ok: false,
          status: 503,
          message: "Preview gateway inactive in this window",
          retryable: true,
        });
        return;
      }
      sendReply(replyPort, {
        ok: false,
        status: 503,
        message: "Preview gateway temporarily unavailable",
      });
    }
  };

  const onMessage = (ev: MessageEvent) => {
    if (!isSwPreviewRequest(ev.data)) return;
    const replyPort = ev.ports[0];
    if (!replyPort) return;
    if (target?.controller && ev.source && ev.source !== target.controller) {
      sendReply(replyPort, {
        ok: false,
        status: 503,
        message: "Preview gateway controller mismatch",
        retryable: true,
      });
      return;
    }
    void handleRequest(ev.data, replyPort);
  };

  if (target) {
    target.addEventListener("message", onMessage);
    target.startMessages?.();
  }

  return {
    activate() {
      if (mode === "disposed") return;
      mode = "active";
      flushBootWaiters();
    },
    deactivate() {
      if (mode === "disposed") return;
      mode = "inactive";
      flushBootWaiters();
    },
    dispose() {
      if (mode === "disposed") return;
      mode = "disposed";
      flushBootWaiters();
      target?.removeEventListener("message", onMessage);
    },
  };
}
