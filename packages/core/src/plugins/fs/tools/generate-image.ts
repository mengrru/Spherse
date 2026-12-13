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

export interface ImageCardDetails {
  type: "image";
  status: "generating" | "done" | "error";
  path?: string;
  prompt: string;
  model?: string;
  mimeType?: string;
  errorMessage?: string;
}

export interface ImageCardResultDetails extends ImageCardDetails {
  cardType: "image";
}

type ImageDetails = ImageCardDetails | ImageCardResultDetails;

type ImageResult = { content: { type: "text"; text: string }[]; details: ImageDetails };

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

function failure(prompt: string, message: string): ImageResult {
  return {
    content: [{ type: "text", text: `图片生成失败：${message}` }],
    details: { type: "image", status: "error", prompt, errorMessage: message },
  };
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function loadReferenceImages(
  paths: readonly string[],
  projectRoot: string,
  fsPort: FsPort,
  policy: AccessPolicy,
): Promise<{ ok: true; images: ImageContent[] } | { ok: false; message: string }> {
  if (paths.length > MAX_REFERENCE_IMAGES) {
    return {
      ok: false,
      message: `参考图数量超出上限：最多支持 ${MAX_REFERENCE_IMAGES} 张，当前传入 ${paths.length} 张。`,
    };
  }

  const images: ImageContent[] = [];
  let totalBytes = 0;

  for (const rawPath of paths) {
    if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
      return { ok: false, message: "参考图路径不能为空。" };
    }
    let rel: string;
    try {
      rel = toProjectRelativePath(projectRoot, rawPath);
      policy.assertRead(rel);
    } catch (err) {
      return { ok: false, message: (err as Error).message ?? `无权读取参考图：${rawPath}` };
    }

    const stat = await fsPort.stat(rel);
    if (!stat || !stat.isFile) {
      return { ok: false, message: `找不到参考图文件：${rawPath}` };
    }
    if (stat.size <= 0) {
      return { ok: false, message: `参考图文件为空：${rawPath}` };
    }
    if (stat.size > MAX_REFERENCE_IMAGE_BYTES) {
      return {
        ok: false,
        message: `参考图 "${rawPath}" 大小（${formatMb(stat.size)}）超过单图上限（${formatMb(MAX_REFERENCE_IMAGE_BYTES)}）。`,
      };
    }
    if (totalBytes + stat.size > MAX_TOTAL_REFERENCE_BYTES) {
      return {
        ok: false,
        message: `参考图总大小超过上限（${formatMb(MAX_TOTAL_REFERENCE_BYTES)}）。`,
      };
    }

    let bytes: Uint8Array;
    try {
      bytes = await fsPort.readBinaryFile(rel);
    } catch {
      return { ok: false, message: `无法读取参考图文件：${rawPath}` };
    }

    if (bytes.byteLength <= 0 || bytes.byteLength > MAX_REFERENCE_IMAGE_BYTES) {
      return {
        ok: false,
        message: `参考图 "${rawPath}" 大小不符合要求（上限 ${formatMb(MAX_REFERENCE_IMAGE_BYTES)}）。`,
      };
    }
    totalBytes += bytes.byteLength;
    if (totalBytes > MAX_TOTAL_REFERENCE_BYTES) {
      return {
        ok: false,
        message: `参考图总大小超过上限（${formatMb(MAX_TOTAL_REFERENCE_BYTES)}）。`,
      };
    }

    const mimeType = sniffImageMime(bytes);
    if (!mimeType) {
      return {
        ok: false,
        message: `参考图 "${rawPath}" 格式不受支持，仅支持 PNG、JPEG、WebP 或 GIF 图片。`,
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
          content: [{ type: "text", text: "图片生成未配置：缺少 provider/model/apiKey，请在设置中配置图片生成模型与 API Key。" }],
          details: { type: "image", status: "error", prompt, errorMessage: "not-configured" },
        };
      }

      const refPaths = params.reference_images ?? [];
      let referenceBlocks: ImageContent[] = [];
      if (refPaths.length > 0) {
        if (models.supportsImageInput && !models.supportsImageInput(modelId)) {
          return failure(
            prompt,
            `当前图片模型 "${modelId}" 不支持图生图（参考图输入），请在设置中切换为支持图生图的模型。`,
          );
        }
        const loaded = await loadReferenceImages(refPaths, projectRoot, fsPort, policy);
        if (!loaded.ok) {
          return failure(prompt, loaded.message);
        }
        referenceBlocks = loaded.images;
      }

      onUpdate?.({
        content: [{ type: "text", text: "正在生成图片..." }],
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
        const failed = failure(prompt, (err as Error).message ?? String(err));
        onUpdate?.(failed);
        return failed;
      }

      if (!result) {
        return {
          content: [{ type: "text", text: `图片生成失败：无法解析模型 ${modelId}` }],
          details: { type: "image", status: "error", prompt, errorMessage: "model-not-found" },
        };
      }

      if (result.stopReason === "aborted") {
        const failed = failure(prompt, result.errorMessage ?? "已取消");
        onUpdate?.(failed);
        return failed;
      }

      if (result.stopReason === "error") {
        const failed = failure(prompt, result.errorMessage ?? "未知错误");
        onUpdate?.(failed);
        return failed;
      }

      const image = result.output.find((block): block is ImageContent => block.type === "image");
      if (!image) {
        const failed = failure(prompt, "模型未返回图片内容");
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

      const successText = `已生成图片：${prompt}\n图片已保存至：${destRel}`;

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
