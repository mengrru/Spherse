import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { RpcErrorCode, type RpcCallFrame, type RpcServerFrame } from "@spherse/contracts";
import { RpcAppError, toAppError, type RpcConnectionState, type RpcLogger } from "../context.js";
import type { RpcHandlerEntry, RpcRegistry } from "./registry.js";
import type { RpcMethodSchema } from "./define.js";

export type ProjectMethodIndex = ReadonlyMap<string, RpcMethodSchema>;

export interface TieredRpcDispatcherOptions {
  appMethods: ReadonlyMap<string, RpcHandlerEntry>;
  projectMethods: ProjectMethodIndex;
  resolveProject(projectId: string): Pick<RpcRegistry, "methods"> | undefined;
  beforeCall?(): void | Promise<void>;
  logger: RpcLogger;
}

type ProjectMethods = Pick<RpcRegistry, "methods">;

function parseParams(schema: TSchema, raw: unknown): { ok: true; params: unknown } | { ok: false } {
  if (raw === undefined) {
    try {
      return { ok: true, params: Value.Parse(schema, {}) };
    } catch {
      return { ok: false };
    }
  }
  return Value.Check(schema, raw) ? { ok: true, params: raw } : { ok: false };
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

export class TieredRpcDispatcher {
  private readonly appMethods: ReadonlyMap<string, RpcHandlerEntry>;
  private readonly projectMethods: ProjectMethodIndex;
  private readonly resolveProject: (projectId: string) => ProjectMethods | undefined;
  private readonly beforeCall: (() => void | Promise<void>) | undefined;
  private readonly logger: RpcLogger;

  constructor(options: TieredRpcDispatcherOptions) {
    this.appMethods = options.appMethods;
    this.projectMethods = options.projectMethods;
    this.resolveProject = options.resolveProject;
    this.beforeCall = options.beforeCall;
    this.logger = options.logger;
  }

  async dispatchCall(
    frame: RpcCallFrame,
    send: (frame: RpcServerFrame) => void,
    conn: RpcConnectionState,
  ): Promise<void> {
    try {
      await this.beforeCall?.();
    } catch (err) {
      this.fail(frame, send, err, "rpc beforeCall failed");
      return;
    }
    const projectSchema = this.projectMethods.get(frame.method);
    let entry: RpcHandlerEntry | undefined;
    let params: unknown;
    if (projectSchema) {
      const checked = parseParams(projectSchema.params, frame.params);
      if (!checked.ok) {
        this.reject(frame, send, RpcErrorCode.InvalidParams, `Invalid params for ${frame.method}`);
        return;
      }
      params = checked.params;
      const projectId = projectIdOf(params);
      if (typeof projectId !== "string") {
        this.reject(frame, send, RpcErrorCode.InvalidParams, `Invalid params for ${frame.method}`);
        return;
      }
      let project: ProjectMethods | undefined;
      try {
        project = this.resolveProject(projectId);
      } catch (err) {
        this.fail(frame, send, err, "rpc resolve project failed");
        return;
      }
      if (!project) {
        this.fail(
          frame,
          send,
          new RpcAppError(RpcErrorCode.AppNotFound, `Unknown project: ${projectId}`),
          "rpc resolve project failed",
        );
        return;
      }
      entry = project.methods.get(frame.method);
    } else {
      entry = this.appMethods.get(frame.method);
    }
    if (!entry) {
      this.reject(frame, send, RpcErrorCode.MethodNotFound, `Method not found: ${frame.method}`);
      return;
    }
    if (!projectSchema) {
      const checked = parseParams(entry.params, frame.params);
      if (!checked.ok) {
        this.reject(frame, send, RpcErrorCode.InvalidParams, `Invalid params for ${frame.method}`);
        return;
      }
      params = checked.params;
    }
    try {
      const data = await entry.handler(params ?? {}, conn);
      send({ type: "result", id: frame.id, ok: true, data });
    } catch (err) {
      this.fail(frame, send, err, "rpc method failed");
    }
  }

  private reject(frame: RpcCallFrame, send: (frame: RpcServerFrame) => void, code: number, message: string): void {
    send({ type: "result", id: frame.id, ok: false, error: { code, message } });
  }

  private fail(frame: RpcCallFrame, send: (frame: RpcServerFrame) => void, err: unknown, message: string): void {
    const appError = toAppError(err);
    if (appError.code === RpcErrorCode.InternalError) {
      this.logger.warn({ err, method: frame.method }, message);
    }
    send({
      type: "result",
      id: frame.id,
      ok: false,
      error: {
        code: appError.code,
        message: appError.message,
        ...(appError.data !== undefined ? { data: appError.data } : {}),
      },
    });
  }
}

function projectIdOf(params: unknown): unknown {
  if (typeof params !== "object" || params === null) return undefined;
  return (params as { projectId?: unknown }).projectId;
}
