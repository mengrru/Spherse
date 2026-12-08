import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ProjectRecord, ProjectRegistry } from "../registry.js";
import type { PreviewTicketManager } from "../preview-tickets.js";
import { notFound } from "../errors.js";
import { registerPreviewRoutes } from "./preview.js";
import { registerDownloadRoutes } from "./download.js";
import { registerImagesRoutes } from "./images.js";
import { registerAttachmentsRoutes } from "./attachments.js";
import { registerUploadRoutes } from "./upload.js";
import { registerConnectionRoutes } from "./connection.js";

declare module "fastify" {
  interface FastifyRequest {
    project?: ProjectRecord;
  }
}

export interface RouteOptions {
  authRequired?: boolean;
  previewTickets?: PreviewTicketManager;
}

export function registerAllRoutes(
  fastify: FastifyInstance,
  registry: ProjectRegistry,
  options: RouteOptions,
): void {
  fastify.addHook("preHandler", async (req: FastifyRequest) => {
    const projectId = (req.params as Record<string, string> | undefined)?.projectId;
    if (projectId === undefined) return;
    const record = registry.get(projectId);
    if (!record) throw notFound("Unknown project");
    req.project = record;
  });

  registerConnectionRoutes(fastify, registry, { authRequired: options?.authRequired ?? false });
  registerPreviewRoutes(fastify, registry, options?.previewTickets);
  registerDownloadRoutes(fastify, registry);
  registerImagesRoutes(fastify, registry);
  registerAttachmentsRoutes(fastify, registry);
  registerUploadRoutes(fastify, registry);
}
