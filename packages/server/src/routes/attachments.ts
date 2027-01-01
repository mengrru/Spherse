import type { FastifyInstance } from "fastify";
import type { ProjectRegistry } from "../registry.js";
import { AccessDeniedError, ValidationError } from "@spherse/core";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_FILE_ATTACHMENT_BYTES,
  schemas,
} from "@spherse/contracts";
import { badRequest, forbidden } from "../errors.js";

function mapAttachmentError(err: unknown): never {
  if (err instanceof AccessDeniedError) throw forbidden("Access denied");
  if (err instanceof ValidationError) throw badRequest(err.message);
  throw err;
}

function parsePositiveDimension(value: unknown): number | undefined {
  if (typeof value !== "string" || value.trim().length === 0) return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function parseKindField(value: unknown): "image" | "file" {
  if (value === "image" || value === "file") return value;
  throw badRequest("Invalid attachment kind");
}

async function readStreamWithLimit(
  stream: AsyncIterable<Buffer>,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw badRequest("File too large");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

export function registerAttachmentsRoutes(
  fastify: FastifyInstance,
  _registry: ProjectRegistry,
): void {
  fastify.post<{
    Params: { projectId: string };
  }>(
    "/api/projects/:projectId/attachments",
    {
      schema: {
        response: { 200: schemas.attachmentUploadResponse },
      },
    },
    async (req) => {
      let fileBuffer: Buffer | undefined;
      let mimeType: string | undefined;
      let filename: string | undefined;
      let kind: "image" | "file" | undefined;
      let width: number | undefined;
      let height: number | undefined;

      try {
        for await (const part of req.parts({ limits: { fileSize: MAX_FILE_ATTACHMENT_BYTES } })) {
          if (part.type === "file") {
            if (part.fieldname !== "file" || fileBuffer !== undefined) {
              part.file.resume();
              continue;
            }
            mimeType = part.mimetype;
            filename = part.filename;
            const limit = kind === "image" ? MAX_ATTACHMENT_BYTES : MAX_FILE_ATTACHMENT_BYTES;
            fileBuffer = await readStreamWithLimit(part.file, limit);
          } else if (part.fieldname === "kind") {
            if (kind !== undefined) {
              throw badRequest("Duplicate attachment kind");
            }
            kind = parseKindField(part.value);
          } else if (part.fieldname === "width") {
            width = parsePositiveDimension(part.value);
          } else if (part.fieldname === "height") {
            height = parsePositiveDimension(part.value);
          }
        }
      } catch (err) {
        if (
          err instanceof Error &&
          (err as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE"
        ) {
          throw badRequest("File too large");
        }
        throw err;
      }

      if (!fileBuffer) {
        throw badRequest("Missing file");
      }

      const project = req.project!.handle.project;
      const resolvedKind = kind ?? "image";
      try {
        const saved = await project.saveAttachment(fileBuffer, mimeType, {
          kind: resolvedKind,
          filename,
        });
        if (saved.type === "file") {
          return {
            type: saved.type,
            path: saved.path,
            mimeType: saved.mimeType,
            name: saved.name,
            bytes: saved.bytes,
          };
        }
        return {
          type: saved.type,
          path: saved.path,
          mimeType: saved.mimeType,
          ...(width !== undefined ? { width } : {}),
          ...(height !== undefined ? { height } : {}),
          bytes: saved.bytes,
        };
      } catch (err) {
        mapAttachmentError(err);
      }
    },
  );
}
