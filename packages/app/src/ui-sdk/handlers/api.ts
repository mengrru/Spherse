import { RpcErrorCode } from "@spherse/contracts";
import { isRpcError } from "../../lib/rpc/errors";
import type { ProjectRpcClient } from "../../lib/rpc/typed";
import { registerAction } from "../registry";
import { respond } from "../respond";

type ApiArgs = Record<string, unknown>;
type AllowResult = { ok: true; value: Promise<unknown> } | { ok: false; error: "bad_request" };
type AllowEntry = (rpc: ProjectRpcClient, args: ApiArgs) => AllowResult;

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function isPlainObject(v: unknown): v is ApiArgs {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseOptionalInt(
  v: unknown,
  min: number,
  max?: number,
): { ok: true; value: number | undefined } | { ok: false } {
  if (v === undefined) return { ok: true, value: undefined };
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || (max !== undefined && v > max)) {
    return { ok: false };
  }
  return { ok: true, value: v };
}

const DEFAULT_MESSAGES_PAGE_LIMIT = 20;

const ALLOWLIST: Record<string, AllowEntry> = {
  "agents.list": (r) => ({ ok: true, value: r.call("agents.list") }),
  "agents.get": (r, a) => ({ ok: true, value: r.call("agents.get", { id: str(a.id) }) }),
  "sessions.list": (r, a) => ({
    ok: true,
    value: r.call("sessions.listByAgent", { agentId: str(a.agentId) }),
  }),
  "sessions.listProject": (r, a) => {
    const perPage = parseOptionalInt(a.perPage, 1, 100);
    if (!perPage.ok) return { ok: false, error: "bad_request" };
    return {
      ok: true,
      value: r.call(
        "sessions.listProject",
        perPage.value !== undefined ? { perPage: perPage.value } : undefined,
      ),
    };
  },
  "sessions.get": (r, a) => {
    const agentId = str(a.agentId);
    const id = str(a.id);
    if (!agentId || !id) return { ok: false, error: "bad_request" };
    return { ok: true, value: r.call("sessions.get", { agentId, sessionId: id }) };
  },
  "sessions.messages": (r, a) => ({
    ok: true,
    value: r.call("sessions.messages", { agentId: str(a.agentId), sessionId: str(a.id) }),
  }),
  "sessions.messagesPage": (r, a) => {
    const agentId = str(a.agentId);
    const id = str(a.id);
    if (!agentId || !id) return { ok: false, error: "bad_request" };
    const limit = parseOptionalInt(a.limit, 1, 200);
    const before = parseOptionalInt(a.before, 0);
    if (!limit.ok || !before.ok) return { ok: false, error: "bad_request" };
    return {
      ok: true,
      value: r.call("sessions.messagesPage", {
        agentId,
        sessionId: id,
        limit: limit.value ?? DEFAULT_MESSAGES_PAGE_LIMIT,
        ...(before.value !== undefined ? { before: before.value } : {}),
      }),
    };
  },
  "sessions.status": (r, a) => ({
    ok: true,
    value: r.call("sessions.status", { agentId: str(a.agentId), sessionId: str(a.id) }),
  }),
  "sessions.search": (r, a) => {
    if (typeof a.q !== "string") return { ok: false, error: "bad_request" };
    const limit = parseOptionalInt(a.limit, 1, 100);
    if (!limit.ok) return { ok: false, error: "bad_request" };
    return {
      ok: true,
      value: r.call("sessions.search", {
        q: a.q,
        ...(limit.value !== undefined ? { limit: limit.value } : {}),
      }),
    };
  },
  "content.get": (r, a) => ({
    ok: true,
    value: r.call("content.read", { path: str(a.path) }).catch((err: unknown) => {
      if (isRpcError(err, RpcErrorCode.AppNotFound, RpcErrorCode.AppAccessDenied)) return null;
      throw err;
    }),
  }),
  "content.listDir": (r, a) => {
    const p = str(a.path);
    return {
      ok: true,
      value: r
        .call("content.list", p ? { path: p } : undefined)
        .catch((err: unknown) => {
          if (isRpcError(err, RpcErrorCode.AppNotFound, RpcErrorCode.AppAccessDenied)) return [];
          throw err;
        }),
    };
  },
  "content.stat": (r, a) => ({ ok: true, value: r.call("content.stat", { path: str(a.path) }) }),
  fileTree: (r) => ({
    ok: true,
    value: r.call("content.fileTree").catch((err: unknown) => {
      if (isRpcError(err, RpcErrorCode.AppNotFound, RpcErrorCode.AppAccessDenied)) return [];
      throw err;
    }),
  }),
};

registerAction("api.call", async (params, ctx) => {
  const { op, args } = params as { op: unknown; args: unknown };
  if (!ctx.rpc || typeof op !== "string") {
    respond(ctx, false, { error: "bad_request" });
    return;
  }
  if (args !== undefined && args !== null && !isPlainObject(args)) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }
  if (!Object.hasOwn(ALLOWLIST, op)) {
    respond(ctx, false, { error: "unknown_op" });
    return;
  }
  const handler = ALLOWLIST[op];
  const invocation = handler(ctx.rpc, (args as ApiArgs | null) ?? {});
  if (!invocation.ok) {
    respond(ctx, false, { error: invocation.error });
    return;
  }
  try {
    const data = await invocation.value;
    respond(ctx, true, data);
  } catch {
    respond(ctx, false, { error: "request_failed" });
  }
});
