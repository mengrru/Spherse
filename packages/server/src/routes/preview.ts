import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import type { Stats } from "node:fs";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import {
  serverAccessPolicy,
  toProjectRelativePath,
  AccessDeniedError,
} from "@spherse/core";
import { resolveOsPath } from "@spherse/core/node";
import { schemas } from "@spherse/contracts";
import {
  buildPreviewAssetHeaders,
  buildPreviewHtmlHeaders,
  buildPreviewNotModifiedHeaders,
  buildPreviewSdkHeaders,
  formatPreviewEtag,
  injectPreviewSdk,
  isAttachmentPreviewExtension,
  isAttachmentPreviewPath,
  isPreviewHtmlExtension,
  isPreviewNotModified,
  isPreviewSdkRequest,
  parseByteRange,
  PREVIEW_MAX_HTML_BYTES,
  resolvePreviewExtension,
} from "@spherse/sdk/preview";
import { SDK_SOURCE } from "@spherse/sdk/source";
import type { ProjectRegistry } from "../registry.js";
import type { PreviewTicketManager } from "../preview-tickets.js";
import { forbidden, notFound } from "../errors.js";

type PreviewParams = { projectId: string; "*": string };

async function handlePreview(req: FastifyRequest<{ Params: PreviewParams }>, reply: FastifyReply): Promise<unknown> {
  const relativePath = req.params["*"];
  const root = req.project!.handle.project.rootPath;
  const isHead = req.method === "HEAD";

  if (isPreviewSdkRequest(relativePath)) {
    return reply.headers(buildPreviewSdkHeaders()).send(isHead ? null : SDK_SOURCE);
  }

  const policy = serverAccessPolicy(root);
  let canonicalPath: string;
  try {
    canonicalPath = toProjectRelativePath(root, relativePath);
    policy.assertRead(canonicalPath);
  } catch (err) {
    if (err instanceof AccessDeniedError) throw forbidden("Access denied");
    throw err;
  }
  const ext = resolvePreviewExtension(canonicalPath);
  if (!ext) {
    throw forbidden("File type not allowed");
  }
  if (isAttachmentPreviewPath(canonicalPath) && !isAttachmentPreviewExtension(ext)) {
    throw forbidden("File type not allowed");
  }
  const absolutePath = resolveOsPath(root, canonicalPath);

  let stat: Stats;
  try {
    stat = await fs.stat(absolutePath);
  } catch {
    throw notFound("Not found");
  }

  if (!stat.isFile()) {
    throw notFound("Not found");
  }

  const isHtml = isPreviewHtmlExtension(ext);
  if (isHtml && stat.size > PREVIEW_MAX_HTML_BYTES) {
    return reply
      .code(413)
      .headers({
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      })
      .send(isHead ? null : "HTML preview file too large");
  }

  const etag = formatPreviewEtag(stat.size, stat.mtimeMs);
  if (isPreviewNotModified(req.headers["if-none-match"], etag)) {
    return reply.code(304).headers(buildPreviewNotModifiedHeaders(etag)).send();
  }

  try {
    if (isHtml) {
      if (isHead) {
        return reply
          .headers(buildPreviewHtmlHeaders(ext, etag, { sandboxCsp: true }))
          .send(null);
      }
      const buffer = await fs.readFile(absolutePath);
      const payload = Buffer.from(injectPreviewSdk(buffer.toString("utf8")), "utf8");
      return reply
        .headers(buildPreviewHtmlHeaders(ext, etag, { sandboxCsp: true }))
        .send(payload);
    }

    const rangeHeader = req.headers.range;
    const range = typeof rangeHeader === "string" ? parseByteRange(rangeHeader, stat.size) : null;

    if (range) {
      const headers = buildPreviewAssetHeaders(ext, etag, { ...range, totalSize: stat.size });
      if (isHead) {
        return reply.code(206).headers(headers).send(null);
      }
      return reply
        .code(206)
        .headers(headers)
        .send(createReadStream(absolutePath, { start: range.start, end: range.end }));
    }

    const headers = buildPreviewAssetHeaders(ext, etag, undefined, stat.size);
    if (isHead) {
      return reply.headers(headers).send(null);
    }
    return reply
      .headers(headers)
      .send(createReadStream(absolutePath));
  } catch {
    throw notFound("Not found");
  }
}

export function registerPreviewRoutes(
  fastify: FastifyInstance,
  _registry: ProjectRegistry,
  previewTickets?: PreviewTicketManager,
): void {
  if (previewTickets) {
    fastify.post<{ Params: { projectId: string } }>(
      "/api/projects/:projectId/preview-ticket",
      {
        schema: {
          response: {
            200: schemas.previewTicketResponse,
          },
        },
      },
      async (req) => previewTickets.issue(req.project!.projectId),
    );
  }

  fastify.get<{ Params: PreviewParams }>(
    "/api/projects/:projectId/preview/*",
    { exposeHeadRoute: false },
    async (req, reply) => handlePreview(req, reply),
  );
  fastify.head<{ Params: PreviewParams }>(
    "/api/projects/:projectId/preview/*",
    async (req, reply) => handlePreview(req, reply),
  );

  fastify.get<{ Params: PreviewParams & { ticket: string } }>(
    "/api/projects/:projectId/preview/__ticket/:ticket/*",
    { exposeHeadRoute: false },
    async (req, reply) => handlePreview(req as FastifyRequest<{ Params: PreviewParams }>, reply),
  );
  fastify.head<{ Params: PreviewParams & { ticket: string } }>(
    "/api/projects/:projectId/preview/__ticket/:ticket/*",
    async (req, reply) => handlePreview(req as FastifyRequest<{ Params: PreviewParams }>, reply),
  );
}
