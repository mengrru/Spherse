import { Type } from "@sinclair/typebox";
import type { AccessPolicy } from "../../../services/access/access-policy.js";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";
import type { FsPort } from "../../../store/fs-port.js";
import { bytesToBase64, utf8ToBytes } from "../../../utils/bytes.js";
import { sniffImageMime } from "../../../utils/image-mime.js";
import { toProjectRelativePath } from "../../../utils/path-safety.js";
import {
  collapseInlineText,
  escapeLinkText,
  escapeLinkUrl,
  isRecord,
  MAX_HTTP_URL_LENGTH,
  postDeepSeekJson,
  sanitizeExternalUrl,
  truncateText,
  validateHttpUrl,
} from "../client.js";

export const IMAGE_SEARCH_TOOL_NAME = "image_search";

export const MAX_IMAGE_SEARCH_BYTES = 32 * 1024 * 1024;
export const MAX_IMAGE_SEARCH_REQUEST_BYTES = 48 * 1024 * 1024;

const DEFAULT_COUNT = 10;
const MIN_COUNT = 1;
const MAX_COUNT = 50;
const MAX_QUERY_CHARS = 10_000;
const TIMEOUT_MS = 60_000;

const RegionSchema = Type.Object(
  {
    x_min: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
    y_min: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
    x_max: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
    y_max: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
  },
  {
    description:
      "Optional normalized crop region [0, 1] for mode='image' (defaults to 0, 0, 1, 1; requires x_max > x_min and y_max > y_min).",
  },
);

const ImageSearchParams = Type.Object({
  mode: Type.Union([Type.Literal("text"), Type.Literal("image")], {
    description:
      '"text" to search images by text query; "image" to search related/similar images from a workspace image file or URL.',
  }),
  query: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: MAX_QUERY_CHARS,
      description: 'Search query (required for mode="text"; optional auxiliary query for mode="image").',
    }),
  ),
  image_path: Type.Optional(
    Type.String({
      description:
        'Project-relative path to a query image for mode="image" (PNG/JPEG/GIF/WebP, <=32 MiB; accepts chat attachments, generated images, or workspace files). Mutually exclusive with image_url.',
    }),
  ),
  image_url: Type.Optional(
    Type.String({
      maxLength: MAX_HTTP_URL_LENGTH,
      description: 'Public HTTP/HTTPS URL of a query image for mode="image". Mutually exclusive with image_path.',
    }),
  ),
  region: Type.Optional(RegionSchema),
  count: Type.Optional(
    Type.Integer({
      minimum: MIN_COUNT,
      maximum: MAX_COUNT,
      description: "Number of results to return (1-50, default 10).",
    }),
  ),
  ori_question: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: MAX_QUERY_CHARS,
      description: "Optional original user question that triggered this search.",
    }),
  ),
  need_content: Type.Optional(
    Type.Boolean({
      description: "Whether to include interleaved page text and image segments in results (default false).",
    }),
  ),
});

export interface ImageSearchCardItem {
  title: string;
  pageUrl: string;
  imageUrl?: string;
  thumbnailUrl?: string;
  originUrl?: string;
  imageAlt?: string;
  snippet?: string;
  siteName?: string;
}

export interface ImageSearchCardDetails {
  type: "image_search";
  mode: "text" | "image";
  query?: string;
  imagePath?: string;
  items: ImageSearchCardItem[];
}

export interface ImageSearchCardResultDetails extends ImageSearchCardDetails {
  cardType: "image_search";
}

export type ImageSearchToolDetails = ImageSearchCardDetails | ImageSearchCardResultDetails;

interface ParsedImageSearchItem {
  card: ImageSearchCardItem;
  summary: string;
  date?: string;
  contentSegments: string[];
}

export interface ImageSearchDeps {
  readonly projectRoot: string;
  readonly fsPort: FsPort;
  readonly policy: AccessPolicy;
  readonly fetch?: typeof fetch;
  readonly getApiKey: () => string | undefined;
  readonly timeoutMs?: number;
}

function validateRegion(region: {
  x_min?: number;
  y_min?: number;
  x_max?: number;
  y_max?: number;
}): { x_min: number; y_min: number; x_max: number; y_max: number } {
  const xMin = region.x_min ?? 0;
  const yMin = region.y_min ?? 0;
  const xMax = region.x_max ?? 1;
  const yMax = region.y_max ?? 1;
  for (const [name, value] of [
    ["x_min", xMin],
    ["y_min", yMin],
    ["x_max", xMax],
    ["y_max", yMax],
  ] as const) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
      throw new Error(`region.${name} must be a finite number between 0 and 1.`);
    }
  }
  if (xMax <= xMin || yMax <= yMin) {
    throw new Error("region requires x_max > x_min and y_max > y_min.");
  }
  return { x_min: xMin, y_min: yMin, x_max: xMax, y_max: yMax };
}

export function parseImageSearchResponse(body: unknown): ParsedImageSearchItem[] {
  if (!isRecord(body) || !Array.isArray(body.results)) return [];
  const items: ParsedImageSearchItem[] = [];
  for (const raw of body.results) {
    if (items.length >= MAX_COUNT) break;
    if (!isRecord(raw)) continue;
    const pageUrl = sanitizeExternalUrl(raw.url) ?? "";
    const imageObj = isRecord(raw.image) ? raw.image : undefined;
    const imageUrl = imageObj ? sanitizeExternalUrl(imageObj.url) : undefined;
    const thumbnailUrl = imageObj ? sanitizeExternalUrl(imageObj.thumbnail_url) : undefined;
    const originUrl = imageObj ? sanitizeExternalUrl(imageObj.originurl) : undefined;
    const imageAlt =
      imageObj && typeof imageObj.image_alt === "string"
        ? truncateText(collapseInlineText(imageObj.image_alt), 240) || undefined
        : undefined;

    if (!pageUrl && !imageUrl && !thumbnailUrl && !originUrl) continue;

    const rawTitle = typeof raw.title === "string" ? collapseInlineText(raw.title) : "";
    const siteName =
      typeof raw.site_name === "string"
        ? truncateText(collapseInlineText(raw.site_name), 120) || undefined
        : undefined;
    const title = truncateText(rawTitle || imageAlt || siteName || pageUrl || "Image", 240);
    const snippet =
      typeof raw.snippet === "string"
        ? truncateText(collapseInlineText(raw.snippet), 400) || undefined
        : undefined;
    const summary = typeof raw.summary === "string" ? raw.summary.trim() : "";
    const date = typeof raw.date === "string" ? collapseInlineText(raw.date) || undefined : undefined;

    const contentSegments: string[] = [];
    if (Array.isArray(raw.content)) {
      for (const seg of raw.content) {
        if (!isRecord(seg)) continue;
        if (seg.type === "text" && typeof seg.text === "string" && seg.text.trim()) {
          contentSegments.push(seg.text.trim());
        } else if (seg.type === "image") {
          const imgUrl = sanitizeExternalUrl(seg.img_url);
          if (imgUrl) {
            const alt = typeof seg.img_alt === "string" ? escapeLinkText(seg.img_alt) : "";
            contentSegments.push(`![${alt}](${escapeLinkUrl(imgUrl)})`);
          }
        }
      }
    }

    items.push({
      card: {
        title,
        pageUrl,
        ...(imageUrl ? { imageUrl } : {}),
        ...(thumbnailUrl ? { thumbnailUrl } : {}),
        ...(originUrl ? { originUrl } : {}),
        ...(imageAlt ? { imageAlt } : {}),
        ...(snippet ? { snippet } : {}),
        ...(siteName ? { siteName } : {}),
      },
      summary,
      ...(date ? { date } : {}),
      contentSegments,
    });
  }
  return items;
}

export function formatImageSearchResults(
  items: readonly ParsedImageSearchItem[],
  query?: string,
): string {
  if (items.length === 0) {
    return query ? `No image search results found for: ${query}` : "No image search results found.";
  }
  return items
    .map((item, idx) => {
      const { card } = item;
      const lines: string[] = [];
      if (card.pageUrl) {
        lines.push(`${idx + 1}. [${escapeLinkText(card.title)}](${escapeLinkUrl(card.pageUrl)})`);
      } else {
        lines.push(`${idx + 1}. ${card.title}`);
      }
      const meta: string[] = [];
      if (card.siteName) meta.push(card.siteName);
      if (item.date) meta.push(item.date);
      if (meta.length > 0) lines.push(`   ${meta.join(" · ")}`);
      const primaryImg = card.imageUrl ?? card.thumbnailUrl ?? card.originUrl;
      if (primaryImg) lines.push(`   Image: ${primaryImg}`);
      if (card.imageAlt && card.imageAlt !== card.title) lines.push(`   Alt: ${card.imageAlt}`);
      const desc = item.summary || card.snippet;
      if (desc) lines.push(`   ${desc}`);
      if (item.contentSegments.length > 0) {
        lines.push(`   ${item.contentSegments.join("\n   ")}`);
      }
      return lines.join("\n");
    })
    .join("\n\n");
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export function createImageSearchTool(
  deps: ImageSearchDeps,
): TypeBoxAgentTool<typeof ImageSearchParams, ImageSearchToolDetails> {
  const { projectRoot, fsPort, policy } = deps;
  const doFetch = deps.fetch ?? fetch;
  const getApiKey = deps.getApiKey;
  const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS;

  return {
    name: IMAGE_SEARCH_TOOL_NAME,
    label: "Image Search",
    description:
      'Search for images on the web via DeepSeek Search API. Supports mode="text" (text-to-image search) and mode="image" (reverse/similar image search from a workspace image path or public URL, with optional normalized crop region). Results are automatically displayed to the user as a thumbnail grid card — do not call render_card to display them.',
    parameters: ImageSearchParams,
    async execute(_toolCallId, params, signal) {
      if (signal?.aborted) {
        throw new Error("Image search was aborted.");
      }
      const apiKey = getApiKey();
      if (!apiKey) {
        throw new Error("Image search is not available: DeepSeek API Key is not configured in settings.");
      }

      const mode = params.mode;
      if (mode !== "text" && mode !== "image") {
        throw new Error('mode must be "text" or "image".');
      }

      const count = params.count ?? DEFAULT_COUNT;
      if (!Number.isInteger(count) || count < MIN_COUNT || count > MAX_COUNT) {
        throw new Error(`count must be an integer between ${MIN_COUNT} and ${MAX_COUNT}.`);
      }

      const rawQuery = typeof params.query === "string" ? params.query.trim() : "";
      if (params.query !== undefined && !rawQuery) {
        throw new Error("query must not be empty or whitespace-only when provided.");
      }
      if (rawQuery.length > MAX_QUERY_CHARS) {
        throw new Error(`query exceeds maximum length of ${MAX_QUERY_CHARS} characters.`);
      }

      const oriQuestion =
        typeof params.ori_question === "string" ? params.ori_question.trim() : "";
      if (oriQuestion.length > MAX_QUERY_CHARS) {
        throw new Error(`ori_question exceeds maximum length of ${MAX_QUERY_CHARS} characters.`);
      }

      const needContent = params.need_content === true;
      const body: Record<string, unknown> = {
        type: mode === "text" ? "text_to_image" : "image_to_image",
        count,
        need_content: needContent,
      };
      if (oriQuestion) body.ori_question = oriQuestion;

      let canonicalImagePath: string | undefined;

      if (mode === "text") {
        if (!rawQuery) {
          throw new Error('query is required when mode is "text".');
        }
        if (params.image_path !== undefined || params.image_url !== undefined || params.region !== undefined) {
          throw new Error('image_path, image_url, and region are only allowed when mode is "image".');
        }
        body.query = rawQuery;
      } else {
        const hasPath = typeof params.image_path === "string" && params.image_path.trim().length > 0;
        const hasUrl = typeof params.image_url === "string" && params.image_url.trim().length > 0;
        if (hasPath === hasUrl) {
          throw new Error('Exactly one of image_path or image_url must be provided when mode is "image".');
        }
        if (rawQuery) {
          body.query = rawQuery;
        }
        const validatedRegion = params.region ? validateRegion(params.region) : undefined;

        if (hasUrl) {
          const normalizedUrl = validateHttpUrl(params.image_url!);
          body.image = {
            url: normalizedUrl,
            ...(validatedRegion ? { region: validatedRegion } : {}),
          };
        } else {
          const rel = toProjectRelativePath(projectRoot, params.image_path!.trim());
          policy.assertRead(rel);

          const stat = await fsPort.stat(rel);
          if (!stat || !stat.isFile) {
            throw new Error(`Query image file not found: ${rel}`);
          }
          if (stat.size <= 0) {
            throw new Error(`Query image file is empty: ${rel}`);
          }
          if (stat.size > MAX_IMAGE_SEARCH_BYTES) {
            throw new Error(
              `Query image "${rel}" (${formatMb(stat.size)}) exceeds the ${formatMb(MAX_IMAGE_SEARCH_BYTES)} limit.`,
            );
          }

          const bytes = await fsPort.readBinaryFile(rel);
          if (bytes.byteLength <= 0 || bytes.byteLength > MAX_IMAGE_SEARCH_BYTES) {
            throw new Error(
              `Query image "${rel}" size is invalid (must be 1 byte to ${formatMb(MAX_IMAGE_SEARCH_BYTES)}).`,
            );
          }

          const mime = sniffImageMime(bytes);
          if (!mime) {
            throw new Error(
              `Unsupported query image format for "${rel}". Supported formats: PNG, JPEG, WebP, GIF.`,
            );
          }

          const base64 = bytesToBase64(bytes);
          const shellBody: Record<string, unknown> = {
            ...body,
            image: {
              base64: "",
              ...(validatedRegion ? { region: validatedRegion } : {}),
            },
          };
          const requestBytes = utf8ToBytes(JSON.stringify(shellBody)).byteLength + base64.length;
          if (requestBytes > MAX_IMAGE_SEARCH_REQUEST_BYTES) {
            throw new Error(
              `Image search request body (${formatMb(requestBytes)}) exceeds the ${formatMb(MAX_IMAGE_SEARCH_REQUEST_BYTES)} limit.`,
            );
          }

          canonicalImagePath = rel;
          body.image = {
            base64,
            ...(validatedRegion ? { region: validatedRegion } : {}),
          };
        }
      }

      const parsed = await postDeepSeekJson({
        path: "/search",
        apiKey,
        body,
        fetch: doFetch,
        signal,
        timeoutMs,
        label: "Image search",
      });

      const items = parseImageSearchResponse(parsed);
      const cardItems = items
        .map((item) => item.card)
        .filter((card) => Boolean(card.thumbnailUrl || card.imageUrl || card.originUrl));

      const baseDetails: ImageSearchCardDetails = {
        type: "image_search",
        mode,
        ...(rawQuery ? { query: truncateText(rawQuery, 500) } : {}),
        ...(canonicalImagePath ? { imagePath: canonicalImagePath } : {}),
        items: cardItems,
      };
      const details: ImageSearchToolDetails =
        cardItems.length > 0 ? { ...baseDetails, cardType: "image_search" } : baseDetails;

      return {
        content: [{ type: "text" as const, text: formatImageSearchResults(items, rawQuery || undefined) }],
        details,
      };
    },
  };
}
