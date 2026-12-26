import type { AssistantImages, ImageContent, ImagesContext } from "@earendil-works/pi-ai";
import { Type } from "@sinclair/typebox";
import type { AccessPolicy } from "../../../services/access/access-policy.js";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";
import type { FsPort } from "../../../store/fs-port.js";
import { base64ToBytes, bytesToBase64 } from "../../../utils/bytes.js";
import { IMAGE_MIME_TO_EXT, sniffImageMime } from "../../../utils/image-mime.js";
import { randomBytes } from "../../../utils/random.js";
import { toProjectRelativePath } from "../../../utils/path-safety.js";
import type { ModelsService } from "../../../services/models/models-service.js";

export const MAX_REFERENCE_IMAGES = 4;
export const MAX_REFERENCE_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_REFERENCE_BYTES = 20 * 1024 * 1024;

const GenerateImageParams = Type.Object({
  prompt: Type.String({ description: "Text description (prompt) of the image to generate or the edits to apply" }),
  reference_images: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "Optional list of project-relative paths to source/reference images for image-to-image generation or editing (up to 4 images; PNG/JPEG/WebP/GIF; <=10MB each, <=20MB total). Accepts user chat attachments (.spherse/attachments/...), previously generated images (.spherse/generated-images/...), or regular project image files.",
    }),
  ),
  size: Type.Optional(
    Type.String({
      description:
        'Image size, e.g. "1024x1024", "1536x1024", "1024x1536", "auto". Varies by model; omit to use the model default.',
    }),
  ),
  quality: Type.Optional(
    Type.String({
      description:
        'Image quality: GPT image models use "low" | "medium" | "high" | "auto"; dall-e-3 uses "standard" | "hd". Omit to use the model default.',
    }),
  ),
});

const GENERATED_DIR = ".spherse/generated-images";

export type ImageGenerationErrorCode =
  | "not_configured"
  | "model_not_found"
  | "image_input_unsupported"
  | "reference_too_many"
  | "reference_empty_path"
  | "reference_access_denied"
  | "reference_not_found"
  | "reference_empty"
  | "reference_too_large"
  | "reference_total_too_large"
  | "reference_read_failed"
  | "reference_unsupported_mime"
  | "aborted"
  | "no_image_returned"
  | "provider_error"
  | "unknown";

export interface ImageCardDetails {
  type: "image";
  status: "generating" | "done" | "error";
  path?: string;
  prompt: string;
  model?: string;
  mimeType?: string;
  errorMessage?: string;
  errorCode?: ImageGenerationErrorCode;
  errorParams?: Record<string, string | number>;
}

export interface ImageCardResultDetails extends ImageCardDetails {
  cardType: "image";
}

type ImageDetails = ImageCardDetails | ImageCardResultDetails;

type ImageResult = { content: { type: "text"; text: string }[]; details: ImageCardResultDetails };

export type GenerateImageModels = Pick<ModelsService, "getImageModel" | "generateImage"> &
  Partial<Pick<ModelsService, "supportsImageInput">>;

export interface GenerateImageToolDeps {
  readonly projectRoot: string;
  readonly fsPort: FsPort;
  readonly policy: AccessPolicy;
  readonly models: GenerateImageModels;
}

function buildFilename(mimeType: string): string {
  const ext = IMAGE_MIME_TO_EXT[mimeType as keyof typeof IMAGE_MIME_TO_EXT] ?? "png";
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const ts =
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}` +
    `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  const hex = Array.from(randomBytes(2), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${ts}-${hex}.${ext}`;
}

function failure(
  prompt: string,
  errorCode: ImageGenerationErrorCode,
  message: string,
  errorParams?: Record<string, string | number>,
): ImageResult {
  return {
    content: [{ type: "text", text: `Image generation failed: ${message}` }],
    details: {
      type: "image",
      cardType: "image",
      status: "error",
      prompt,
      errorMessage: message,
      errorCode,
      ...(errorParams ? { errorParams } : {}),
    },
  };
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

type LoadReferenceOutcome =
  | { ok: true; images: ImageContent[] }
  | {
      ok: false;
      errorCode: ImageGenerationErrorCode;
      message: string;
      errorParams?: Record<string, string | number>;
    };

async function loadReferenceImages(
  paths: readonly string[],
  projectRoot: string,
  fsPort: FsPort,
  policy: AccessPolicy,
): Promise<LoadReferenceOutcome> {
  if (paths.length > MAX_REFERENCE_IMAGES) {
    return {
      ok: false,
      errorCode: "reference_too_many",
      message: `Too many reference images: maximum is ${MAX_REFERENCE_IMAGES}, got ${paths.length}.`,
      errorParams: { max: MAX_REFERENCE_IMAGES, count: paths.length },
    };
  }

  const images: ImageContent[] = [];
  let totalBytes = 0;

  for (const rawPath of paths) {
    if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
      return {
        ok: false,
        errorCode: "reference_empty_path",
        message: "Reference image path must not be empty.",
      };
    }
    let rel: string;
    try {
      rel = toProjectRelativePath(projectRoot, rawPath);
      policy.assertRead(rel);
    } catch (err) {
      return {
        ok: false,
        errorCode: "reference_access_denied",
        message: (err as Error).message ?? `Access denied for reference image: ${rawPath}`,
        errorParams: { path: rawPath },
      };
    }

    const stat = await fsPort.stat(rel);
    if (!stat || !stat.isFile) {
      return {
        ok: false,
        errorCode: "reference_not_found",
        message: `Reference image not found: ${rawPath}`,
        errorParams: { path: rawPath },
      };
    }
    if (stat.size <= 0) {
      return {
        ok: false,
        errorCode: "reference_empty",
        message: `Reference image file is empty: ${rawPath}`,
        errorParams: { path: rawPath },
      };
    }
    if (stat.size > MAX_REFERENCE_IMAGE_BYTES) {
      const size = formatMb(stat.size);
      const limit = formatMb(MAX_REFERENCE_IMAGE_BYTES);
      return {
        ok: false,
        errorCode: "reference_too_large",
        message: `Reference image "${rawPath}" (${size}) exceeds the per-image limit (${limit}).`,
        errorParams: { path: rawPath, size, limit },
      };
    }
    if (totalBytes + stat.size > MAX_TOTAL_REFERENCE_BYTES) {
      const limit = formatMb(MAX_TOTAL_REFERENCE_BYTES);
      return {
        ok: false,
        errorCode: "reference_total_too_large",
        message: `Total reference image size exceeds the limit (${limit}).`,
        errorParams: { limit },
      };
    }

    let bytes: Uint8Array;
    try {
      bytes = await fsPort.readBinaryFile(rel);
    } catch {
      return {
        ok: false,
        errorCode: "reference_read_failed",
        message: `Unable to read reference image: ${rawPath}`,
        errorParams: { path: rawPath },
      };
    }

    if (bytes.byteLength <= 0) {
      return {
        ok: false,
        errorCode: "reference_empty",
        message: `Reference image file is empty: ${rawPath}`,
        errorParams: { path: rawPath },
      };
    }
    if (bytes.byteLength > MAX_REFERENCE_IMAGE_BYTES) {
      const limit = formatMb(MAX_REFERENCE_IMAGE_BYTES);
      return {
        ok: false,
        errorCode: "reference_too_large",
        message: `Reference image "${rawPath}" size is invalid (limit ${limit}).`,
        errorParams: { path: rawPath, size: formatMb(bytes.byteLength), limit },
      };
    }
    totalBytes += bytes.byteLength;
    if (totalBytes > MAX_TOTAL_REFERENCE_BYTES) {
      const limit = formatMb(MAX_TOTAL_REFERENCE_BYTES);
      return {
        ok: false,
        errorCode: "reference_total_too_large",
        message: `Total reference image size exceeds the limit (${limit}).`,
        errorParams: { limit },
      };
    }

    const mimeType = sniffImageMime(bytes);
    if (!mimeType) {
      return {
        ok: false,
        errorCode: "reference_unsupported_mime",
        message: `Reference image "${rawPath}" has an unsupported format; only PNG, JPEG, WebP, or GIF is supported.`,
        errorParams: { path: rawPath },
      };
    }

    images.push({
      type: "image",
      data: bytesToBase64(bytes),
      mimeType,
    });
  }

  return { ok: true, images };
}

export function createGenerateImageTool(deps: GenerateImageToolDeps): TypeBoxAgentTool<typeof GenerateImageParams, ImageDetails> {
  const { projectRoot, fsPort, policy, models } = deps;

  return {
    name: "generate_image",
    label: "Generate Image",
    description:
      `**AI image generation & editing tool.** Generates a brand-new image from a text prompt, or edits/transforms existing image(s) when \`reference_images\` are provided (supports user chat attachments under \`.spherse/attachments/\`, previously generated images under \`${GENERATED_DIR}/\`, and regular project image files). The output is displayed as an image card in the chat and saved automatically under \`${GENERATED_DIR}\`; the user can export it to a project file via the button at the top-right of the card. **Note: a successfully generated image is shown to the user as a card automatically — do not call the render_card tool to render it.**`,
    parameters: GenerateImageParams,
    async execute(_toolCallId, params, signal, onUpdate) {
      const prompt = params.prompt;
      const modelId = models.getImageModel();
      if (!modelId) {
        return {
          content: [{ type: "text", text: "Image generation is not configured: please configure an image model and API key in Settings." }],
          details: {
            type: "image",
            cardType: "image",
            status: "error",
            prompt,
            errorMessage: "not-configured",
            errorCode: "not_configured",
          },
        };
      }

      const refPaths = params.reference_images ?? [];
      let referenceBlocks: ImageContent[] = [];
      if (refPaths.length > 0) {
        if (models.supportsImageInput && !models.supportsImageInput(modelId)) {
          return failure(
            prompt,
            "image_input_unsupported",
            `Image model "${modelId}" does not support reference image input; switch to an image-to-image model in Settings.`,
            { model: modelId },
          );
        }
        const loaded = await loadReferenceImages(refPaths, projectRoot, fsPort, policy);
        if (!loaded.ok) {
          return failure(prompt, loaded.errorCode, loaded.message, loaded.errorParams);
        }
        referenceBlocks = loaded.images;
      }

      onUpdate?.({
        content: [{ type: "text", text: "Generating image..." }],
        details: { type: "image", status: "generating", prompt },
      });

      const context: ImagesContext = {
        input: [...referenceBlocks, { type: "text", text: prompt }],
      };

      let result: AssistantImages | null;
      try {
        result = await models.generateImage(modelId, context, {
          ...(signal ? { signal } : {}),
          ...(params.size ? { size: params.size } : {}),
          ...(params.quality ? { quality: params.quality } : {}),
        });
      } catch (err) {
        const failed = failure(prompt, "provider_error", (err as Error).message ?? String(err));
        onUpdate?.(failed);
        return failed;
      }

      if (!result) {
        return {
          content: [{ type: "text", text: `Image generation failed: unable to resolve model ${modelId}` }],
          details: {
            type: "image",
            cardType: "image",
            status: "error",
            prompt,
            errorMessage: "model-not-found",
            errorCode: "model_not_found",
            errorParams: { model: modelId },
          },
        };
      }

      if (result.stopReason === "aborted") {
        const failed = failure(prompt, "aborted", result.errorMessage ?? "aborted");
        onUpdate?.(failed);
        return failed;
      }

      if (result.stopReason === "error") {
        const failed = result.errorMessage
          ? failure(prompt, "provider_error", result.errorMessage)
          : failure(prompt, "unknown", "unknown error");
        onUpdate?.(failed);
        return failed;
      }

      const image = result.output.find((block): block is ImageContent => block.type === "image");
      if (!image) {
        const failed = failure(prompt, "no_image_returned", "Model did not return image content");
        onUpdate?.(failed);
        return failed;
      }

      const buf = base64ToBytes(image.data);
      let destRel: string;
      do {
        const filename = buildFilename(image.mimeType);
        destRel = `${GENERATED_DIR}/${filename}`;
        toProjectRelativePath(projectRoot, destRel);
      } while ((await fsPort.stat(destRel)) !== null);

      await fsPort.mkdirp(GENERATED_DIR);
      await fsPort.writeBinaryFile(destRel, buf);

      const details: ImageCardResultDetails = {
        type: "image",
        cardType: "image",
        status: "done",
        path: destRel,
        prompt,
        model: modelId,
        mimeType: image.mimeType,
      };

      const successText = `Generated image: ${prompt}\nSaved to: ${destRel}`;

      onUpdate?.({
        content: [{ type: "text", text: successText }],
        details,
      });

      return {
        content: [{ type: "text", text: successText }],
        details,
      };
    },
  };
}
