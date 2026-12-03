import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ProjectRegistry, ProjectContextCompat } from "../registry.js";
import { notFound } from "../errors.js";
import { registerPreviewRoutes } from "./preview.js";
import { registerDownloadRoutes } from "./download.js";
import { registerImagesRoutes } from "./images.js";
import { registerAttachmentsRoutes } from "./attachments.js";
import { registerUploadRoutes } from "./upload.js";
import { registerConnectionRoutes } from "./connection.js";

declare module "fastify" {
  interface FastifyRequest {
    projectCtx?: ProjectContextCompat;
  }
}

export interface RouteOptions {
  authRequired?: boolean;
}

export function registerAllRoutes(
  fastify: FastifyInstance,
  registry: ProjectRegistry,
  options: RouteOptions,
): void {
  fastify.addHook("preHandler", async (req: FastifyRequest) => {
    const projectId = (req.params as Record<string, string> | undefined)?.projectId;
    if (projectId === undefined) return;
    const ctx = registry.get(projectId);
    if (!ctx) throw notFound("Unknown project");
    req.projectCtx = ctx;
  });

  registerConnectionRoutes(fastify, registry, { authRequired: options?.authRequired ?? false });
  registerPreviewRoutes(fastify, registry);
  registerDownloadRoutes(fastify, registry);
  registerImagesRoutes(fastify, registry);
  registerAttachmentsRoutes(fastify, registry);
  registerUploadRoutes(fastify, registry);
}
