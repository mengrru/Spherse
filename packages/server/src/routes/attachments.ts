import type { FastifyInstance } from "fastify";
import type { ProjectRegistry } from "../registry.js";
import { AccessDeniedError, ValidationError } from "@spherse/core";
import {
  MAX_ATTACHMENT_BYTES,
  parseContract,
  schemas,
  type AttachmentDeleteRequest,
} from "@spherse/contracts";
import { badRequest, forbidden } from "../errors.js";

function mapAttachmentError(err: unknown): never {
  if (err instanceof AccessDeniedError) throw forbidden("Access denied");
  if (err instanceof ValidationError) throw badRequest(err.message);
  throw err;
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
      let width: number | undefined;
      let height: number | undefined;

      try {
        for await (const part of req.parts({ limits: { fileSize: MAX_ATTACHMENT_BYTES } })) {
          if (part.type === "file") {
            if (part.fieldname !== "file" || fileBuffer !== undefined) {
              part.file.resume();
              continue;
            }
            mimeType = part.mimetype;
            fileBuffer = await part.toBuffer();
          } else if (part.fieldname === "width") {
            const n = Number(part.value);
            if (Number.isFinite(n)) width = n;
          } else if (part.fieldname === "height") {
            const n = Number(part.value);
            if (Number.isFinite(n)) height = n;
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
      try {
        const saved = await project.saveAttachment(fileBuffer, mimeType);
        return parseContract(schemas.attachmentUploadResponse, {
          type: saved.type,
          path: saved.path,
          mimeType: saved.mimeType,
          ...(width !== undefined ? { width } : {}),
          ...(height !== undefined ? { height } : {}),
          bytes: saved.bytes,
        });
      } catch (err) {
        mapAttachmentError(err);
      }
    },
  );

  fastify.delete<{
    Params: { projectId: string };
    Body: AttachmentDeleteRequest;
  }>(
    "/api/projects/:projectId/attachments",
    {
      schema: {
        body: schemas.attachmentDeleteRequest,
        response: { 200: schemas.okResponse },
      },
    },
    async (req) => {
      let parsed: AttachmentDeleteRequest;
      try {
        parsed = parseContract(schemas.attachmentDeleteRequest, req.body);
      } catch {
        throw badRequest("Missing 'path'");
      }
      const project = req.project!.handle.project;
      try {
        await project.deleteAttachment(parsed.path);
      } catch (err) {
        mapAttachmentError(err);
      }
      return parseContract(schemas.okResponse, { ok: true });
    },
  );
}
