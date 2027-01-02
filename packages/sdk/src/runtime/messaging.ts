import { SDK_VERSION } from "../meta.js";
import type { SpherseSdkError } from "../types.js";

/**
 * Request/response + fire-and-forget messaging over `window.postMessage`.
 *
 * The iframe is the sender; the host (renderer) is the listener that owns the real
 * ApiClient. `call()` tags a request with an id and resolves when the matching
 * `spherse:response` message arrives (or rejects on the timeout, default 10s).
 */

type Resolver = (ok: boolean, data: unknown) => void;

const pending: Record<string, Resolver> = {};
const DEFAULT_TIMEOUT = 10_000;

function genId(): string {
  return "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

interface ActionMessage {
  type: "spherse:action";
  action: string;
  params: Record<string, unknown>;
  sdk: string;
  requestId?: string;
}

interface ResponseMessage {
  type: "spherse:response";
  requestId: string;
  ok: boolean;
  data?: unknown;
}

/** Send an action to the host. With `requestId`, expects a `spherse:response` reply. */
export function postAction(
  action: string,
  params: Record<string, unknown> | null,
  requestId: string | null,
): void {
  const msg: ActionMessage = {
    type: "spherse:action",
    action,
    params: params ?? {},
    sdk: SDK_VERSION,
  };
  if (requestId) msg.requestId = requestId;
  window.parent.postMessage(msg, "*");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isPlainObject(value)) return undefined;
  const keys = Object.keys(value);
  const out: Record<string, string> = {};
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const item = value[key];
    if (typeof item !== "string") return undefined;
    Object.defineProperty(out, key, {
      value: item,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

function toStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== "string") return undefined;
  }
  return value.slice() as string[];
}

function createSdkError(data: unknown): SpherseSdkError {
  const payload = isPlainObject(data) ? data : null;
  const code =
    payload && typeof payload.error === "string" && payload.error
      ? payload.error
      : "spherse:error";
  const err = new Error(code) as SpherseSdkError;
  err.code = code;
  if (payload) {
    if (typeof payload.currentVersion === "string") err.currentVersion = payload.currentVersion;
    const fields = toStringRecord(payload.fields);
    if (fields) err.fields = fields;
    const validNames = toStringArray(payload.validNames);
    if (validNames) err.validNames = validNames;
    if (typeof payload.detail === "string") err.detail = payload.detail;
  }
  return err;
}

function createTimeoutError(): SpherseSdkError {
  const err = new Error("spherse:timeout") as SpherseSdkError;
  err.code = "spherse:timeout";
  return err;
}

/** Call a host action and await its reply. Rejects on timeout or host error. */
export function call<T = unknown>(
  action: string,
  params: Record<string, unknown> | null,
  timeoutMs = DEFAULT_TIMEOUT,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = genId();
    const timer = setTimeout(() => {
      if (!pending[id]) return;
      delete pending[id];
      reject(createTimeoutError());
    }, timeoutMs);

    pending[id] = (ok, data) => {
      clearTimeout(timer);
      delete pending[id];
      if (ok) resolve(data as T);
      else reject(createSdkError(data));
    };

    postAction(action, params, id);
  });
}

/** Fire an action without waiting for a reply. */
export function fire(action: string, params: Record<string, unknown> | null): void {
  postAction(action, params, null);
}

/** Wire up the single `message` listener that resolves pending `call()`s. */
export function installResponseListener(): void {
  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window.parent) return;
    const data = event.data as ResponseMessage | null;
    if (!data || data.type !== "spherse:response") return;
    const resolver = pending[data.requestId];
    if (resolver) resolver(data.ok, data.data);
  });
}
