import {
  parseContract,
  RpcErrorCode,
  schemas,
  type SyncConflictChoiceContract,
  type SyncCycleResultContract,
  type SyncResolveConflictResponse,
  type SyncStatusSnapshotContract,
} from "@spherse/contracts";
import { RpcAppError } from "../host/errors.js";
import { defineProjectGroup } from "../registry/index.js";

export interface SyncProjectPort {
  getStatus(projectId: string): Promise<SyncStatusSnapshotContract>;
  enable(projectId: string, spaceName?: string): Promise<SyncCycleResultContract>;
  bind(projectId: string, cloudSpaceId: string): Promise<SyncCycleResultContract>;
  unbind(projectId: string): Promise<void>;
  deleteCloudSpace(projectId: string): Promise<void>;
  syncNow(projectId: string): Promise<SyncCycleResultContract>;
  resolveConflict(
    projectId: string,
    canonicalPath: string,
    choice: SyncConflictChoiceContract,
  ): Promise<SyncResolveConflictResponse>;
}

export interface SyncProjectGroupConfig {
  sync: SyncProjectPort;
}

export function mapSyncErrorToRpc(err: unknown): never {
  if (err instanceof RpcAppError) throw err;
  if (err && typeof err === "object" && "status" in err && "code" in err) {
    const status = (err as { status?: unknown }).status;
    const code = (err as { code?: unknown }).code;
    const message = err instanceof Error ? err.message : String(err);
    if (typeof status === "number" && typeof code === "string") {
      if (status === 401 || status === 403) {
        throw new RpcAppError(RpcErrorCode.AppAccessDenied, message, { code, status });
      }
      if (status === 404) {
        throw new RpcAppError(RpcErrorCode.AppNotFound, message, { code, status });
      }
      throw new RpcAppError(RpcErrorCode.AppInvalidState, message, { code, status });
    }
  }
  throw err;
}

export const syncProjectGroup = defineProjectGroup<SyncProjectGroupConfig>({
  name: "rpc-sync-project",
  inject: ["project"],
  methods: {
    "sync.getStatus": (ctx, config) => {
      const project = ctx.project;
      return async () => {
        try {
          return parseContract(
            schemas.syncStatusSnapshot,
            await config.sync.getStatus(project.projectId),
          );
        } catch (err) {
          mapSyncErrorToRpc(err);
        }
      };
    },
    "sync.enable": (ctx, config) => {
      const project = ctx.project;
      return async (params) => {
        try {
          return parseContract(
            schemas.syncCycleResult,
            await config.sync.enable(project.projectId, params.spaceName),
          );
        } catch (err) {
          mapSyncErrorToRpc(err);
        }
      };
    },
    "sync.bind": (ctx, config) => {
      const project = ctx.project;
      return async (params) => {
        try {
          return parseContract(
            schemas.syncCycleResult,
            await config.sync.bind(project.projectId, params.cloudSpaceId),
          );
        } catch (err) {
          mapSyncErrorToRpc(err);
        }
      };
    },
    "sync.unbind": (ctx, config) => {
      const project = ctx.project;
      return async () => {
        try {
          await config.sync.unbind(project.projectId);
          return parseContract(schemas.okResponse, { ok: true });
        } catch (err) {
          mapSyncErrorToRpc(err);
        }
      };
    },
    "sync.deleteCloudSpace": (ctx, config) => {
      const project = ctx.project;
      return async () => {
        try {
          await config.sync.deleteCloudSpace(project.projectId);
          return parseContract(schemas.okResponse, { ok: true });
        } catch (err) {
          mapSyncErrorToRpc(err);
        }
      };
    },
    "sync.syncNow": (ctx, config) => {
      const project = ctx.project;
      return async () => {
        try {
          return parseContract(
            schemas.syncCycleResult,
            await config.sync.syncNow(project.projectId),
          );
        } catch (err) {
          mapSyncErrorToRpc(err);
        }
      };
    },
    "sync.resolveConflict": (ctx, config) => {
      const project = ctx.project;
      return async (params) => {
        try {
          return parseContract(
            schemas.syncResolveConflictResponse,
            await config.sync.resolveConflict(
              project.projectId,
              params.canonicalPath,
              params.choice,
            ),
          );
        } catch (err) {
          mapSyncErrorToRpc(err);
        }
      };
    },
  },
});
