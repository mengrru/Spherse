import type {
  AssistantImages,
  ImagesContext,
  ImageModel,
  Provider,
  ProviderImagesOptions,
} from "@earendil-works/pi-ai";
import { createProvider, envApiKeyAuth } from "@earendil-works/pi-ai";
import { bytesToBase64 } from "../../utils/bytes.js";

export type ZhipuImagesApi = "zhipu-images";

export interface ZhipuImagesModelRecord {
  id: string;
  name: string;
  type: "image";
  provider: "zhipu";
  api: ZhipuImagesApi;
  baseUrl: string;
  input: ("text" | "image")[];
  output: ("text" | "image")[];
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export const ZHIPU_IMAGE_MODELS: Record<string, ZhipuImagesModelRecord> = {
  "glm-image": {
    id: "glm-image",
    name: "GLM Image",
    type: "image",
    provider: "zhipu",
    api: "zhipu-images",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    input: ["text"],
    output: ["image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
};

export function resolveZhipuImageModel(modelId: string): ImageModel<ZhipuImagesApi> {
  const record = ZHIPU_IMAGE_MODELS[modelId];
  if (!record) {
    throw new Error(`Unknown Zhipu image model: ${modelId}`);
  }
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

type ZhipuImagesOptions = ProviderImagesOptions & {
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

interface ImageApiErrorBody {
  error?: { message?: string };
}

interface ImageGenerationItem {
  b64_json?: string;
  url?: string;
  mime_type?: string;
}

function readGenerationItems(json: unknown): ImageGenerationItem[] {
  const data = (json as { data?: unknown } | null | undefined)?.data;
  return Array.isArray(data) ? (data as ImageGenerationItem[]) : [];
}

export async function generateImagesZhipu(
  model: ImageModel<ZhipuImagesApi>,
  context: ImagesContext,
  options?: ZhipuImagesOptions,
): Promise<AssistantImages> {
  const apiKey = options?.apiKey;
  const signal = options?.signal;
  const size = options?.size;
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
    return { ...base, stopReason: "error", errorMessage: "No Zhipu api key provided" };
  }

  if (context.input.some((c) => c.type === "image")) {
    return {
      ...base,
      stopReason: "error",
      errorMessage: `Zhipu model "${model.id}" does not support image-to-image (reference images).`,
    };
  }

  const promptText = context.input
    .filter((c): c is { type: "text"; text: string } => c.type === "text")
    .map((c) => c.text)
    .join("\n");

  const endpoint = `${model.baseUrl}/images/generations`;
  const body: Record<string, unknown> = {
    model: model.id,
    prompt: promptText,
    response_format: "b64_json",
  };
  if (size) body.size = size;
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });

    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as ImageApiErrorBody | null;
      const msg = errBody?.error?.message ?? `Zhipu API error: ${res.status}`;
      return { ...base, stopReason: "error", errorMessage: msg };
    }

    const items = readGenerationItems(await res.json());
    if (items.length === 0) {
      return { ...base, stopReason: "error", errorMessage: "Zhipu API returned no image data" };
    }

    for (const item of items) {
      if (typeof item.b64_json === "string" && item.b64_json.length > 0) {
        base.output.push({
          type: "image",
          data: item.b64_json,
          mimeType: item.mime_type ?? "image/png",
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
      return { ...base, stopReason: "error", errorMessage: "Zhipu API returned no usable image" };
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

export function createZhipuImagesProvider(): Provider {
  return createProvider({
    id: "zhipu",
    name: "Zhipu",
    auth: { apiKey: envApiKeyAuth("Zhipu image API key", ["SPHERSE_IMAGE_API_KEY"]) },
    models: Object.values(ZHIPU_IMAGE_MODELS).map((m) => ({
      id: m.id,
      name: m.name,
      type: m.type,
      provider: m.provider,
      api: m.api,
      baseUrl: m.baseUrl,
      input: m.input,
      output: m.output,
      cost: m.cost,
    })),
    images: { "zhipu-images": { generateImages: generateImagesZhipu } },
  });
}
