import type { ApiClient } from "../../lib/api";
import { registerAction } from "../registry";
import { respond } from "../respond";

type ApiArgs = Record<string, unknown>;
type AllowResult = { ok: true; value: Promise<unknown> } | { ok: false; error: "bad_request" };
type AllowEntry = (client: ApiClient, args: ApiArgs) => AllowResult;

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
  "agents.list": (c) => ({ ok: true, value: c.listAgents() }),
  "agents.get": (c, a) => ({ ok: true, value: c.getAgent(str(a.id)) }),
  "sessions.list": (c, a) => ({ ok: true, value: c.listSessions(str(a.agentId)) }),
  "sessions.listProject": (c, a) => {
    const perPage = parseOptionalInt(a.perPage, 1, 100);
    if (!perPage.ok) return { ok: false, error: "bad_request" };
    return {
      ok: true,
      value: c.listProjectSessions(perPage.value !== undefined ? { perPage: perPage.value } : undefined),
    };
  },
  "sessions.get": (c, a) => {
    const agentId = str(a.agentId);
    const id = str(a.id);
    if (!agentId || !id) return { ok: false, error: "bad_request" };
    return { ok: true, value: c.getSession(agentId, id) };
  },
  "sessions.messages": (c, a) => ({ ok: true, value: c.getSessionMessages(str(a.agentId), str(a.id)) }),
  "sessions.messagesPage": (c, a) => {
    const agentId = str(a.agentId);
    const id = str(a.id);
    if (!agentId || !id) return { ok: false, error: "bad_request" };
    const limit = parseOptionalInt(a.limit, 1, 200);
    const before = parseOptionalInt(a.before, 0);
    if (!limit.ok || !before.ok) return { ok: false, error: "bad_request" };
    return {
      ok: true,
      value: c.getSessionMessagesPage(agentId, id, {
        limit: limit.value ?? DEFAULT_MESSAGES_PAGE_LIMIT,
        ...(before.value !== undefined ? { before: before.value } : {}),
      }),
    };
  },
  "sessions.status": (c, a) => ({ ok: true, value: c.getSessionStatus(str(a.agentId), str(a.id)) }),
  "sessions.search": (c, a) => {
    if (typeof a.q !== "string") return { ok: false, error: "bad_request" };
    const limit = parseOptionalInt(a.limit, 1, 100);
    if (!limit.ok) return { ok: false, error: "bad_request" };
    return {
      ok: true,
      value: c.searchSessions(a.q, limit.value !== undefined ? { limit: limit.value } : undefined),
    };
  },
  "content.get": (c, a) => ({ ok: true, value: c.getContent(str(a.path)) }),
  "content.listDir": (c, a) => ({ ok: true, value: c.listContent(str(a.path)) }),
  "content.stat": (c, a) => ({ ok: true, value: c.stat(str(a.path)) }),
  fileTree: (c) => ({ ok: true, value: c.getFileTree() }),
};

registerAction("api.call", async (params, ctx) => {
  const { op, args } = params as { op: unknown; args: unknown };
  if (!ctx.client || typeof op !== "string") {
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
  const invocation = handler(ctx.client, (args as ApiArgs | null) ?? {});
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
