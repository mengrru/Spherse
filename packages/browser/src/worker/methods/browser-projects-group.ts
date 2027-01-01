import { MAX_PROJECT_ZIP_BYTES, PROJECT_ZIP_ERROR_CODES, RpcErrorCode } from "@spherse/contracts";
import { normalizeProjectName } from "@spherse/core";
import { ProjectConfigNotFoundError, ValidationError } from "@spherse/core/errors";
import { RpcAppError } from "@spherse/rpc/host";
import { defineAppGroup } from "@spherse/rpc/registry";

export interface BrowserCreateProjectOptions {
  template?: "empty" | "quickstart";
  locale?: string;
}

export interface BrowserProjectsGroupConfig {
  createProject(name: string, options?: BrowserCreateProjectOptions): Promise<string>;
  importProject(
    zipBytes: Uint8Array,
    options?: { filename?: string },
  ): Promise<{ projectId: string; projectRoot: string; name: string }>;
  removeProject(projectId: string): Promise<void>;
  deleteProject(projectId: string): Promise<{ cleanupDeferred?: boolean }>;
}

function isQuotaExceededError(err: unknown): boolean {
  return (err as { name?: unknown } | null)?.name === "QuotaExceededError";
}

function zipTooLargeError(): RpcAppError {
  return new RpcAppError(RpcErrorCode.InvalidParams, "Project ZIP exceeds size limit (max 100 MB)", {
    code: PROJECT_ZIP_ERROR_CODES.FILE_TOO_LARGE,
  });
}

export const browserProjectsGroup = defineAppGroup<BrowserProjectsGroupConfig>({
  name: "rpc-browser-projects",
  methods: {
    "browser.createProject": (_ctx, config) => async (params) => {
      let normalizedName: string;
      try {
        normalizedName = normalizeProjectName(params.name);
      } catch (err) {
        if (err instanceof ValidationError) {
          throw new RpcAppError(RpcErrorCode.InvalidParams, "Invalid params for browser.createProject");
        }
        throw err;
      }
      const hasOptions = params.template !== undefined || params.locale !== undefined;
      const projectId = hasOptions
        ? await config.createProject(normalizedName, {
            ...(params.template !== undefined ? { template: params.template } : {}),
            ...(params.locale !== undefined ? { locale: params.locale } : {}),
          })
        : await config.createProject(normalizedName);
      return { projectId };
    },
    "browser.importProject": (_ctx, config) => async (params) => {
      if (!(params.file instanceof Blob)) {
        throw new RpcAppError(
          RpcErrorCode.InvalidParams,
          "Invalid params for browser.importProject: file must be a Blob",
        );
      }
      if (params.file.size === 0) {
        throw new RpcAppError(RpcErrorCode.InvalidParams, "Project ZIP file is empty");
      }
      if (params.file.size > MAX_PROJECT_ZIP_BYTES) {
        throw zipTooLargeError();
      }
      const filename =
        typeof params.filename === "string"
          ? params.filename
          : params.file instanceof File
            ? params.file.name
            : undefined;
      try {
        const bytes = new Uint8Array(await params.file.arrayBuffer());
        if (bytes.byteLength === 0) {
          throw new RpcAppError(RpcErrorCode.InvalidParams, "Project ZIP file is empty");
        }
        if (bytes.byteLength > MAX_PROJECT_ZIP_BYTES) {
          throw zipTooLargeError();
        }
        return await config.importProject(bytes, filename !== undefined ? { filename } : undefined);
      } catch (err) {
        if (err instanceof RpcAppError) throw err;
        if (err instanceof ProjectConfigNotFoundError) {
          throw new RpcAppError(RpcErrorCode.InvalidParams, err.message, {
            code: PROJECT_ZIP_ERROR_CODES.MISSING_PROJECT_CONFIG,
          });
        }
        if (isQuotaExceededError(err)) {
          throw new RpcAppError(RpcErrorCode.AppInvalidState, "Browser storage quota exceeded", {
            code: PROJECT_ZIP_ERROR_CODES.QUOTA_EXCEEDED,
          });
        }
        throw err;
      }
    },
    "browser.removeProject": (_ctx, config) => async (params) => {
      await config.removeProject(params.projectId);
      return { ok: true };
    },
    "browser.deleteProject": (_ctx, config) => async (params) => {
      const result = await config.deleteProject(params.projectId);
      return {
        ok: true,
        ...(result.cleanupDeferred ? { cleanupDeferred: true } : {}),
      };
    },
  },
});
