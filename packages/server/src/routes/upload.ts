import type { FastifyInstance } from "fastify";
import { AccessDeniedError, NotFoundError, ValidationError } from "@spherse/core";
import { parseContract, schemas, UPLOAD_ERROR_CODES } from "@spherse/contracts";
import type { ProjectRegistry } from "../registry.js";
import { badRequest, forbidden, notFound } from "../errors.js";

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

function mapUploadError(err: unknown): never {
  if (err instanceof AccessDeniedError) throw forbidden("Access denied");
  if (err instanceof NotFoundError) throw notFound(err.message);
  if (err instanceof ValidationError) throw badRequest(err.message);
  throw err;
}

export function registerUploadRoutes(
  fastify: FastifyInstance,
  _registry: ProjectRegistry,
): void {
  fastify.post<{ Params: { projectId: string; "*": string } }>(
    "/api/projects/:projectId/upload/*",
    async (req) => {
      const dirPath = req.params["*"];
      const project = req.project!.handle.project;

      try {
        await project.assertUploadDir(dirPath);
      } catch (err) {
        mapUploadError(err);
      }

      let filename: string | undefined;
      let fileBuffer: Buffer | undefined;
      try {
        for await (const part of req.parts({ limits: { fileSize: MAX_UPLOAD_BYTES } })) {
          if (part.type !== "file") continue;
          if (part.fieldname !== "file" || fileBuffer !== undefined) {
            part.file.resume();
            continue;
          }
          filename = part.filename;
          fileBuffer = await part.toBuffer();
        }
      } catch (err) {
        if (
          err instanceof Error &&
          (err as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE"
        ) {
          throw badRequest("File too large", UPLOAD_ERROR_CODES.FILE_TOO_LARGE);
        }
        throw err;
      }

      if (!fileBuffer || filename === undefined) {
        throw badRequest("Missing file");
      }
      if (fileBuffer.byteLength > MAX_UPLOAD_BYTES) {
        throw badRequest("File too large", UPLOAD_ERROR_CODES.FILE_TOO_LARGE);
      }

      try {
        const result = await project.uploadFile(dirPath, filename, fileBuffer);
        return parseContract(schemas.uploadResponse, result);
      } catch (err) {
        mapUploadError(err);
      }
    },
  );
}
