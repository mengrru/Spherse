import path from "node:path";
import { AccessDeniedError, toProjectRelativePath } from "@spherse/core";
import { isPathInside } from "@spherse/core/node";
import { parseContract, RpcErrorCode, schemas } from "@spherse/contracts";
import { RpcAppError } from "@spherse/rpc/host";
import { defineProjectGroup } from "@spherse/rpc/registry";

const DRIVE_PREFIX_RE = /^[a-zA-Z]:/;

function resolveExportDestRelative(root: string, dest: string): string {
  let rel: string;
  if (path.isAbsolute(dest)) {
    if (!isPathInside(root, dest)) {
      throw new AccessDeniedError(`Path traversal denied: ${dest}`);
    }
    const osRel = path.relative(root, dest);
    rel = toProjectRelativePath(root, osRel);
  } else {
    if (DRIVE_PREFIX_RE.test(dest)) {
      throw new AccessDeniedError(`Path traversal denied: ${dest}`);
    }
    rel = toProjectRelativePath(root, dest);
  }
  if (rel.length === 0) {
    throw new AccessDeniedError(`Invalid export destination: ${dest}`);
  }
  return rel;
}

export const imagesExportGroup = defineProjectGroup({
  name: "rpc-images-export",
  inject: ["project"],
  methods: {
    "images.export": (ctx) => {
      const project = ctx.project;
      return async (params) => {
        const root = project.rootPath;
        try {
          const destRel = resolveExportDestRelative(root, params.dest);
          await project.copyFileWithin(params.src, destRel);
        } catch (err) {
          if (err instanceof AccessDeniedError) {
            throw new RpcAppError(RpcErrorCode.AppAccessDenied, "Access denied");
          }
          if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") {
            throw new RpcAppError(RpcErrorCode.AppNotFound, "Source image not found");
          }
          throw err;
        }
        return parseContract(schemas.okResponse, { ok: true });
      };
    },
  },
});
