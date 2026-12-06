import type { AssistantImages, ImageContent } from "@earendil-works/pi-ai";
import { Type } from "@sinclair/typebox";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";
import type { FsPort } from "../../../store/fs-port.js";
import { base64ToBytes } from "../../../utils/bytes.js";
import { randomBytes } from "../../../utils/random.js";
import { resolveProjectPath } from "../../../utils/path-safety.js";
import type { ModelsService } from "../../../services/models/models-service.js";

const GenerateImageParams = Type.Object({
  prompt: Type.String({ description: "Text description (prompt) of the image to generate" }),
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

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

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

export type GenerateImageModels = Pick<ModelsService, "getImageModel" | "generateImage">;

export interface GenerateImageToolDeps {
  readonly projectRoot: string;
  readonly fsPort: FsPort;
  readonly models: GenerateImageModels;
}

function buildFilename(mimeType: string): string {
  const ext = MIME_TO_EXT[mimeType] ?? "png";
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

export function createGenerateImageTool(deps: GenerateImageToolDeps): TypeBoxAgentTool<typeof GenerateImageParams, ImageDetails> {
  const { projectRoot, fsPort, models } = deps;

  return {
    name: "generate_image",
    label: "Generate Image",
    description:
      `**AI image generation tool.** Generates a brand-new image from a text description (prompt) using an AI model, displayed as an image card in the chat. The generated image is saved automatically under ${GENERATED_DIR}; the user can export it to a project file via the button at the top-right of the card. **Note: a successfully generated image is shown to the user as a card automatically — do not call the render_card tool to render it.**`,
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

      onUpdate?.({
        content: [{ type: "text", text: "正在生成图片..." }],
        details: { type: "image", status: "generating", prompt },
      });

      let result: AssistantImages | null;
      try {
        result = await models.generateImage(modelId, { input: [{ type: "text", text: prompt }] }, {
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
        resolveProjectPath(projectRoot, destRel);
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
