import type {
  AssistantImages,
  ImageContent,
  ImagesContext,
  ImageModel,
  ImagesOptions,
  Provider,
  ProviderImagesOptions,
} from "@earendil-works/pi-ai";
import { base64ToBytes, bytesToBase64 } from "../../utils/bytes.js";
import { IMAGE_MIME_TO_EXT, type SniffedImageMime } from "../../utils/image-mime.js";

export type OpenaiImagesApi = "openai-images";

const OPENAI_API_BASE_URL = "https://api.openai.com/v1";

export interface OpenaiImagesModelRecord {
  id: string;
  name: string;
  type: "image";
  provider: "openai";
  api: OpenaiImagesApi;
  baseUrl: string;
  input: ("text" | "image")[];
  output: ("text" | "image")[];
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export const OPENAI_IMAGE_MODELS: Record<string, OpenaiImagesModelRecord> = {
  "gpt-image-2": {
    id: "gpt-image-2",
    name: "GPT Image 2",
    type: "image",
    provider: "openai",
    api: "openai-images",
    baseUrl: OPENAI_API_BASE_URL,
    input: ["text", "image"],
    output: ["image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
  "gpt-image-1.5": {
    id: "gpt-image-1.5",
    name: "GPT Image 1.5",
    type: "image",
    provider: "openai",
    api: "openai-images",
    baseUrl: OPENAI_API_BASE_URL,
    input: ["text", "image"],
    output: ["image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
  "gpt-image-1": {
    id: "gpt-image-1",
    name: "GPT Image 1",
    type: "image",
    provider: "openai",
    api: "openai-images",
    baseUrl: OPENAI_API_BASE_URL,
    input: ["text", "image"],
    output: ["image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
  "gpt-image-1-mini": {
    id: "gpt-image-1-mini",
    name: "GPT Image 1 Mini",
    type: "image",
    provider: "openai",
    api: "openai-images",
    baseUrl: OPENAI_API_BASE_URL,
    input: ["text", "image"],
    output: ["image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
  "dall-e-3": {
    id: "dall-e-3",
    name: "DALL·E 3",
    type: "image",
    provider: "openai",
    api: "openai-images",
    baseUrl: OPENAI_API_BASE_URL,
    input: ["text"],
    output: ["image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
};

function toImageModel(record: OpenaiImagesModelRecord): ImageModel<OpenaiImagesApi> {
  return {
    id: record.id,
    name: record.name,
    type: record.type,
    api: record.api,
    provider: record.provider,
    baseUrl: record.baseUrl,
    input: record.input,
    output: record.output,
    cost: record.cost,
  };
}

export function resolveOpenaiImageModel(modelId: string): ImageModel<OpenaiImagesApi> {
  const record = OPENAI_IMAGE_MODELS[modelId];
  if (!record) {
    throw new Error(`Unknown OpenAI image model: ${modelId}`);
  }
  return toImageModel(record);
}

type OpenaiImagesOptions = ProviderImagesOptions & {
  size?: string;
  quality?: string;
};

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

function inferMimeTypeFromUrl(url: string): string {
  try {
    const u = new URL(url);
    const ext = u.pathname.split(".").pop()?.toLowerCase() ?? "";
    return MIME_BY_EXT[ext] ?? "image/png";
  } catch {
    return "image/png";
  }
}

const DALLE_MODELS = new Set(["dall-e-2", "dall-e-3"]);
const OPENAI_EDIT_MIMES = new Set<string>(["image/png", "image/jpeg", "image/webp"]);

interface ImageApiErrorBody {
  error?: { message?: string };
}

interface ImageGenerationItem {
  b64_json?: string;
  url?: string;
}

function readGenerationItems(json: unknown): ImageGenerationItem[] {
  const data = (json as { data?: unknown } | null | undefined)?.data;
  return Array.isArray(data) ? (data as ImageGenerationItem[]) : [];
}

function buildEditFormData(
  modelId: string,
  promptText: string,
  images: ReadonlyArray<ImageContent>,
  size: string | undefined,
  quality: string | undefined,
): FormData {
  const form = new FormData();
  form.append("model", modelId);
  form.append("prompt", promptText);
  form.append("n", "1");
  if (size) form.append("size", size);
  if (quality) form.append("quality", quality);
  const fieldName = images.length > 1 ? "image[]" : "image";
  images.forEach((img, index) => {
    const bytes = base64ToBytes(img.data);
    const mime = img.mimeType.toLowerCase();
    const ext = IMAGE_MIME_TO_EXT[mime as SniffedImageMime] ?? "png";
    const blob = new Blob([new Uint8Array(bytes)], { type: mime });
    form.append(fieldName, blob, `image-${index}.${ext}`);
  });
  return form;
}

export async function generateImagesOpenai(
  model: ImageModel<OpenaiImagesApi>,
  context: ImagesContext,
  options?: OpenaiImagesOptions,
): Promise<AssistantImages> {
  const apiKey = options?.apiKey;
  const signal = options?.signal;
  const size = options?.size;
  const quality = options?.quality;
  const base: AssistantImages = {
    api: model.api,
    provider: model.provider,
    model: model.id,
    output: [],
    stopReason: "stop",
    timestamp: Date.now(),
  };

  if (signal?.aborted) {
    return { ...base, stopReason: "aborted", errorMessage: "aborted" };
  }
  if (!apiKey) {
    return { ...base, stopReason: "error", errorMessage: "No OpenAI api key provided" };
  }

  const imageInputs = context.input.filter((c): c is ImageContent => c.type === "image");
  if (imageInputs.length > 0) {
    if (!model.input.includes("image")) {
      return {
        ...base,
        stopReason: "error",
        errorMessage: `OpenAI model "${model.id}" does not support image-to-image (reference images).`,
      };
    }
    for (const img of imageInputs) {
      if (!OPENAI_EDIT_MIMES.has(img.mimeType.toLowerCase())) {
        return {
          ...base,
          stopReason: "error",
          errorMessage: `OpenAI image edit does not support reference image format "${img.mimeType}". Use PNG, JPEG, or WebP.`,
        };
      }
    }
  }

  const promptText = context.input
    .filter((c): c is { type: "text"; text: string } => c.type === "text")
    .map((c) => c.text)
    .join("\n");

  const isEdit = imageInputs.length > 0;
  const baseUrl = model.baseUrl.replace(/\/+$/u, "");
  const endpoint = isEdit ? `${baseUrl}/images/edits` : `${baseUrl}/images/generations`;

  try {
    let res: Response;
    if (isEdit) {
      const form = buildEditFormData(model.id, promptText, imageInputs, size, quality);
      res = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        body: form,
        ...(signal ? { signal } : {}),
      });
    } else {
      const body: Record<string, unknown> = {
        model: model.id,
        prompt: promptText,
        n: 1,
      };
      if (size) body.size = size;
      if (quality) body.quality = quality;
      if (DALLE_MODELS.has(model.id)) {
        body.response_format = "b64_json";
      }
      res = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
    }

    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as ImageApiErrorBody | null;
      const msg = errBody?.error?.message ?? `OpenAI API error: ${res.status}`;
      return { ...base, stopReason: "error", errorMessage: msg };
    }

    const items = readGenerationItems(await res.json());
    if (items.length === 0) {
      return { ...base, stopReason: "error", errorMessage: "OpenAI API returned no image data" };
    }

    for (const item of items) {
      if (typeof item.b64_json === "string" && item.b64_json.length > 0) {
        base.output.push({
          type: "image",
          data: item.b64_json,
          mimeType: "image/png",
        });
      } else if (typeof item.url === "string" && item.url.length > 0) {
        const imgRes = await fetch(item.url, ...(signal ? [{ signal }] : []));
        if (!imgRes.ok) {
          return { ...base, stopReason: "error", errorMessage: `Failed to fetch image: ${imgRes.status}` };
        }
        const buf = new Uint8Array(await imgRes.arrayBuffer());
        const mimeType = imgRes.headers.get("content-type") ?? inferMimeTypeFromUrl(item.url);
        base.output.push({ type: "image", data: bytesToBase64(buf), mimeType });
      }
    }

    if (base.output.length === 0) {
      return { ...base, stopReason: "error", errorMessage: "OpenAI API returned no usable image" };
    }

    return base;
  } catch (err) {
    const failure = err as { name?: string; message?: string } | null | undefined;
    if (signal?.aborted || failure?.name === "AbortError") {
      return { ...base, stopReason: "aborted", errorMessage: "aborted" };
    }
    return { ...base, stopReason: "error", errorMessage: failure?.message ?? String(err) };
  }
}

export function withOpenaiImages(base: Provider): Provider {
  const imageModels = Object.values(OPENAI_IMAGE_MODELS).map(toImageModel);
  return {
    id: base.id,
    name: base.name,
    baseUrl: base.baseUrl,
    headers: base.headers,
    auth: base.auth,
    getModels: () => base.getModels(),
    getAllModels: () => [...(base.getAllModels?.() ?? base.getModels()), ...imageModels],
    refreshModels: base.refreshModels?.bind(base),
    refreshModelsAuth: base.refreshModelsAuth,
    filterModels: base.filterModels?.bind(base),
    filterAllModels: base.filterAllModels?.bind(base),
    stream: (model, context, options) => base.stream(model, context, options),
    streamSimple: (model, context, options) => base.streamSimple(model, context, options),
    fetchDeferred: base.fetchDeferred?.bind(base),
    cancelDeferred: base.cancelDeferred?.bind(base),
    classify: base.classify?.bind(base),
    generateImages: (
      model: ImageModel<OpenaiImagesApi>,
      context: ImagesContext,
      options?: ImagesOptions,
    ) => generateImagesOpenai(model, context, options as OpenaiImagesOptions | undefined),
  };
}
