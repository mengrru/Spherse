import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import type { Stats } from "node:fs";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import {
  serverAccessPolicy,
  AccessDeniedError,
} from "@spherse/core";
import { resolveOsPath } from "@spherse/core/node";
import type { ProjectRegistry } from "../registry.js";
import { forbidden, notFound } from "../errors.js";

const BLOCKED_SEGMENTS = new Set([".git", "node_modules"]);

function normalizeSegment(segment: string): string {
  const colonIdx = segment.indexOf(":");
  const withoutStream = colonIdx === -1 ? segment : segment.slice(0, colonIdx);
  const stripped = withoutStream.replace(/[. ]+$/, "");
  return (stripped.length > 0 ? stripped : segment).toLowerCase();
}

function hasBlockedSegment(relativePath: string): boolean {
  return relativePath
    .replace(/\\/g, "/")
    .split("/")
    .some((segment) => BLOCKED_SEGMENTS.has(normalizeSegment(segment)));
}

function contentDispositionFilename(basename: string): string {
  const fallback = basename.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "'");
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(basename)}`;
}

async function handleDownload(req: FastifyRequest<{ Params: { "*": string } }>, reply: FastifyReply): Promise<unknown> {
  const relativePath = req.params["*"];
  const root = req.project!.handle.project.rootPath;

  const policy = serverAccessPolicy(root);
  try {
    policy.assertRead(relativePath);
    if (hasBlockedSegment(relativePath)) throw new AccessDeniedError("Access denied");
  } catch (err) {
    if (err instanceof AccessDeniedError) throw forbidden("Access denied");
    throw err;
  }
  const absolutePath = resolveOsPath(root, relativePath);

  let stat: Stats;
  try {
    stat = await fs.stat(absolutePath);
  } catch {
    throw notFound("Not found");
  }
  if (stat.isDirectory()) throw notFound("Not found");

  const basename = path.basename(absolutePath);
  return reply
    .type("application/octet-stream")
    .header("Content-Disposition", contentDispositionFilename(basename))
    .header("Content-Length", stat.size)
    .header("X-Content-Type-Options", "nosniff")
    .send(createReadStream(absolutePath));
}

export function registerDownloadRoutes(fastify: FastifyInstance, _registry: ProjectRegistry): void {
  fastify.get<{ Params: { "*": string } }>(
    "/api/projects/:projectId/download/*",
    async (req, reply) => handleDownload(req, reply),
  );
}
