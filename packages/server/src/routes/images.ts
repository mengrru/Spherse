import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { ProjectRegistry } from "../registry.js";
import { AccessDeniedError, toProjectRelativePath } from "@spherse/core";
import { isPathInside } from "@spherse/core/node";
import { parseContract, schemas, type ImageExportRequest } from "@spherse/contracts";
import { forbidden, notFound } from "../errors.js";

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

export function registerImagesRoutes(fastify: FastifyInstance, _registry: ProjectRegistry): void {
  fastify.post<{
    Params: { projectId: string };
    Body: ImageExportRequest;
  }>("/api/projects/:projectId/images/export", {
    schema: {
      body: schemas.imageExportRequest,
      response: { 200: schemas.okResponse },
    },
    async handler(req) {
      const { src, dest } = parseContract(schemas.imageExportRequest, req.body);
      const project = req.project!.handle.project;
      const root = project.rootPath;
      try {
        const destRel = resolveExportDestRelative(root, dest);
        await project.copyFileWithin(src, destRel);
      } catch (err) {
        if (err instanceof AccessDeniedError) throw forbidden("Access denied");
        if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") {
          throw notFound("Source image not found");
        }
        throw err;
      }
      return parseContract(schemas.okResponse, { ok: true });
    },
  });
}
