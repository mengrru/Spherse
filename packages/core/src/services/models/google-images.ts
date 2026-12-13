import type {
  AssistantImages,
  ImageContent,
  ImageModel,
  ImagesContext,
  ImagesOptions,
  Provider,
  ProviderImagesOptions,
} from "@earendil-works/pi-ai";

export type GoogleImagesApi = "google-images";

const GOOGLE_API_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

export interface GoogleImagesModelRecord {
  id: string;
  name: string;
  type: "image";
  provider: "google";
  api: GoogleImagesApi;
  baseUrl: string;
  input: ("text" | "image")[];
  output: ("text" | "image")[];
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export const GOOGLE_IMAGE_MODELS: Record<string, GoogleImagesModelRecord> = {
  "gemini-2.5-flash-image": {
    id: "gemini-2.5-flash-image",
    name: "Nano Banana (Gemini 2.5 Flash Image)",
    type: "image",
    provider: "google",
    api: "google-images",
    baseUrl: GOOGLE_API_BASE_URL,
    input: ["text", "image"],
    output: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
  "gemini-3-pro-image-preview": {
    id: "gemini-3-pro-image-preview",
    name: "Nano Banana Pro (Gemini 3 Pro Image Preview)",
    type: "image",
    provider: "google",
    api: "google-images",
    baseUrl: GOOGLE_API_BASE_URL,
    input: ["text", "image"],
    output: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
  "gemini-3.1-flash-image-preview": {
    id: "gemini-3.1-flash-image-preview",
    name: "Nano Banana 2 (Gemini 3.1 Flash Image Preview)",
    type: "image",
    provider: "google",
    api: "google-images",
    baseUrl: GOOGLE_API_BASE_URL,
    input: ["text", "image"],
    output: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
};

function toImageModel(record: GoogleImagesModelRecord): ImageModel<GoogleImagesApi> {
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

export function resolveGoogleImageModel(modelId: string): ImageModel<GoogleImagesApi> {
  const record = GOOGLE_IMAGE_MODELS[modelId];
  if (!record) {
    throw new Error(`Unknown Google image model: ${modelId}`);
  }
  return toImageModel(record);
}

type GoogleImagesOptions = ProviderImagesOptions & {
  size?: string;
  quality?: string;
};

const SUPPORTED_ASPECT_RATIOS = new Set([
  "1:1",
  "2:3",
  "3:2",
  "3:4",
  "4:3",
  "4:5",
  "5:4",
  "9:16",
  "16:9",
  "21:9",
]);

const KNOWN_PIXEL_ASPECT_RATIOS: Record<string, string> = {
  "1024x1024": "1:1",
  "1536x1024": "3:2",
  "1024x1536": "2:3",
  "1792x1024": "16:9",
  "1024x1792": "9:16",
};

const SUPPORTED_INPUT_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

export function normalizeGoogleImageConfig(
  modelId: string,
  size: string | undefined,
): { aspectRatio?: string; imageSize?: string } | undefined {
  if (!size) return undefined;
  const trimmed = size.trim();
  if (trimmed === "" || trimmed.toLowerCase() === "auto") return undefined;

  if (SUPPORTED_ASPECT_RATIOS.has(trimmed)) {
    return { aspectRatio: trimmed };
  }

  const upper = trimmed.toUpperCase();
  if (upper === "0.5K") {
    return modelId.startsWith("gemini-3.1-") ? { imageSize: "0.5K" } : undefined;
  }
  if (upper === "1K" || upper === "2K" || upper === "4K") {
    return modelId.startsWith("gemini-3") ? { imageSize: upper } : undefined;
  }

  const pixelKey = trimmed.toLowerCase();
  if (pixelKey in KNOWN_PIXEL_ASPECT_RATIOS) {
    return { aspectRatio: KNOWN_PIXEL_ASPECT_RATIOS[pixelKey] };
  }

  const match = /^(\d+)x(\d+)$/i.exec(trimmed);
  if (match) {
    const w = Number(match[1]);
    const h = Number(match[2]);
    if (w > 0 && h > 0) {
      const divisor = gcd(w, h);
      const ratio = `${w / divisor}:${h / divisor}`;
      if (SUPPORTED_ASPECT_RATIOS.has(ratio)) {
        return { aspectRatio: ratio };
      }
    }
  }

  return undefined;
}

interface GeminiInlineData {
  mimeType?: string;
  mime_type?: string;
  data?: string;
}

interface GeminiPart {
  text?: string;
  thought?: boolean;
  inlineData?: GeminiInlineData;
  inline_data?: GeminiInlineData;
}

interface GeminiResponseBody {
  error?: { message?: string };
  promptFeedback?: { blockReason?: string };
  candidates?: Array<{
    finishReason?: string;
    content?: { parts?: GeminiPart[] };
  }>;
}

export async function generateImagesGoogle(
  model: ImageModel<GoogleImagesApi>,
  context: ImagesContext,
  options?: GoogleImagesOptions,
): Promise<AssistantImages> {
  const apiKey = options?.apiKey;
  const signal = options?.signal;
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
    return { ...base, stopReason: "error", errorMessage: "No Google api key provided" };
  }

  const imageInputs = context.input.filter((c): c is ImageContent => c.type === "image");
  for (const img of imageInputs) {
    if (!SUPPORTED_INPUT_MIMES.has(img.mimeType.toLowerCase())) {
      return {
        ...base,
        stopReason: "error",
        errorMessage: `Google image model "${model.id}" does not support reference image format "${img.mimeType}". Use PNG, JPEG, or WebP.`,
      };
    }
  }

  const promptText = context.input
    .filter((c): c is { type: "text"; text: string } => c.type === "text")
    .map((c) => c.text)
    .join("\n");

  const parts: Array<{ inlineData: { mimeType: string; data: string } } | { text: string }> = [
    ...imageInputs.map((img) => ({
      inlineData: { mimeType: img.mimeType.toLowerCase(), data: img.data },
    })),
    ...(promptText ? [{ text: promptText }] : []),
  ];

  const imageConfig = normalizeGoogleImageConfig(model.id, options?.size);
  const body: Record<string, unknown> = {
    contents: [{ role: "user", parts }],
    generationConfig: {
      responseModalities: ["TEXT", "IMAGE"],
      ...(imageConfig ? { imageConfig } : {}),
    },
  };

  const baseUrl = model.baseUrl.replace(/\/+$/u, "");
  const endpoint = `${baseUrl}/models/${encodeURIComponent(model.id)}:generateContent`;

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });

    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as GeminiResponseBody | null;
      const msg = errBody?.error?.message ?? `Google API error: ${res.status}`;
      return { ...base, stopReason: "error", errorMessage: msg };
    }

    const json = (await res.json()) as GeminiResponseBody | null;
    const candidate = Array.isArray(json?.candidates) ? json.candidates[0] : undefined;
    const responseParts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    const textNotes: string[] = [];

    for (const part of responseParts) {
      if (part?.thought === true) continue;
      const inline = part?.inlineData ?? part?.inline_data;
      if (inline && typeof inline.data === "string" && inline.data.length > 0) {
        const mimeType =
          (typeof inline.mimeType === "string" && inline.mimeType) ||
          (typeof inline.mime_type === "string" && inline.mime_type) ||
          "image/png";
        base.output.push({ type: "image", data: inline.data, mimeType });
      } else if (typeof part?.text === "string" && part.text.trim().length > 0) {
        textNotes.push(part.text.trim());
        base.output.push({ type: "text", text: part.text });
      }
    }

    const hasImage = base.output.some((block) => block.type === "image");
    if (!hasImage) {
      const blockReason = json?.promptFeedback?.blockReason;
      const finishReason = candidate?.finishReason;
      const detailParts: string[] = [];
      if (blockReason) detailParts.push(`blocked: ${blockReason}`);
      if (finishReason && finishReason !== "STOP") detailParts.push(`finishReason: ${finishReason}`);
      if (textNotes.length > 0) detailParts.push(textNotes.join(" "));
      const msg =
        detailParts.length > 0
          ? `Google API returned no image (${detailParts.join("; ")})`
          : "Google API returned no image data";
      return { ...base, output: [], stopReason: "error", errorMessage: msg };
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

export function withGoogleImages(base: Provider): Provider {
  const imageModels = Object.values(GOOGLE_IMAGE_MODELS).map(toImageModel);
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
      model: ImageModel<GoogleImagesApi>,
      context: ImagesContext,
      options?: ImagesOptions,
    ) => generateImagesGoogle(model, context, options as GoogleImagesOptions | undefined),
  };
}
