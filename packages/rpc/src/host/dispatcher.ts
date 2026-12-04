import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { RpcErrorCode, type RpcCallFrame, type RpcServerFrame } from "@spherse/contracts";
import { RpcAppError, toAppError } from "./errors.js";
import type { RpcConnectionState, RpcHandlerEntry, RpcLogger } from "./ports.js";

export type ProjectMethodIndex = ReadonlyMap<string, { readonly params: TSchema }>;

type ProjectMethods = { readonly methods: ReadonlyMap<string, RpcHandlerEntry> };

export interface RpcDispatcherOptions {
  appMethods: ReadonlyMap<string, RpcHandlerEntry>;
  projectMethods: ProjectMethodIndex;
  resolveProject(projectId: string): ProjectMethods | undefined;
  beforeCall?(frame: RpcCallFrame): void | Promise<void>;
  logger: RpcLogger;
}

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

export class RpcDispatcher {
  private readonly appMethods: ReadonlyMap<string, RpcHandlerEntry>;
  private readonly projectMethods: ProjectMethodIndex;
  private readonly resolveProject: (projectId: string) => ProjectMethods | undefined;
  private readonly beforeCall: ((frame: RpcCallFrame) => void | Promise<void>) | undefined;
  private readonly logger: RpcLogger;

  constructor(options: RpcDispatcherOptions) {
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
      await this.beforeCall?.(frame);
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
