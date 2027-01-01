import { Type } from "@sinclair/typebox";
import type { AccessPolicy } from "../../../services/access/access-policy.js";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";
import type { FsPort } from "../../../store/fs-port.js";
import { toProjectRelativePath } from "../../../utils/path-safety.js";
import { isRecord, postDeepSeekMultipart, toBlobPart } from "../client.js";
import {
  resolveOcrExtension,
  safeOcrUploadFilename,
  validateOcrFileMagic,
} from "../file-sniff.js";

export const OCR_DOCUMENT_TOOL_NAME = "ocr_document";

export const MAX_OCR_FILE_BYTES = 100 * 1024 * 1024;
const TIMEOUT_MS = 195_000;

export type OcrPurpose = "text_recognition" | "rich_layout_recognition";

const OcrDocumentParams = Type.Object({
  path: Type.String({
    minLength: 1,
    description:
      "Project-relative path to a PDF, Word (.doc/.docx), PowerPoint (.ppt/.pptx), or image (.png/.jpg/.jpeg/.webp/.gif/.bmp/.tif/.tiff) file (<=100 MiB, <=1000 pages).",
  }),
  purpose: Type.Optional(
    Type.Union([Type.Literal("text_recognition"), Type.Literal("rich_layout_recognition")], {
      description:
        'Recognition mode: "text_recognition" (default; extracts text directly from text-only Office docs and OCRs other files page by page) or "rich_layout_recognition" (OCRs every page of all files with layout tags).',
    }),
  ),
});

export interface OcrPageResult {
  index: number;
  text: string;
  finishReason: string;
}

export interface OcrUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface OcrDocumentDetails {
  path: string;
  purpose: OcrPurpose;
  pageCount: number;
  truncatedPages: number[];
  usage?: OcrUsage;
}

export interface OcrDocumentDeps {
  readonly projectRoot: string;
  readonly fsPort: FsPort;
  readonly policy: AccessPolicy;
  readonly fetch?: typeof fetch;
  readonly getApiKey: () => string | undefined;
  readonly timeoutMs?: number;
}

export function parseOcrResponse(body: unknown): {
  pages: OcrPageResult[];
  pageCount: number;
  usage?: OcrUsage;
} {
  if (!isRecord(body)) {
    throw new Error("OCR failed: unexpected response shape.");
  }
  if (!Array.isArray(body.pages)) {
    throw new Error("OCR failed: response is missing pages array.");
  }
  const pages: OcrPageResult[] = [];
  for (let i = 0; i < body.pages.length; i++) {
    const raw = body.pages[i];
    if (!isRecord(raw)) continue;
    const index =
      typeof raw.index === "number" && Number.isInteger(raw.index) && raw.index >= 0 ? raw.index : i;
    const text = typeof raw.text === "string" ? raw.text : "";
    const finishReason = typeof raw.finish_reason === "string" ? raw.finish_reason : "stop";
    pages.push({ index, text, finishReason });
  }
  pages.sort((a, b) => a.index - b.index);
  const pageCount =
    typeof body.page_count === "number" && Number.isInteger(body.page_count) && body.page_count >= 0
      ? body.page_count
      : pages.length;

  let usage: OcrUsage | undefined;
  if (isRecord(body.usage)) {
    const inputTokens = typeof body.usage.input_tokens === "number" ? body.usage.input_tokens : 0;
    const outputTokens = typeof body.usage.output_tokens === "number" ? body.usage.output_tokens : 0;
    const totalTokens =
      typeof body.usage.total_tokens === "number"
        ? body.usage.total_tokens
        : inputTokens + outputTokens;
    usage = { inputTokens, outputTokens, totalTokens };
  }

  return { pages, pageCount, ...(usage ? { usage } : {}) };
}

export function formatOcrResult(
  relPath: string,
  pages: readonly OcrPageResult[],
  pageCount: number,
): string {
  if (pages.length === 0) {
    return `OCR completed for \`${relPath}\` but returned no pages.`;
  }
  const total = Math.max(pageCount, pages.length);
  if (pages.length === 1 && total === 1) {
    const page = pages[0];
    const pageNum = page.index + 1;
    const body = page.text || "(Empty page)";
    if (page.finishReason === "length") {
      return `${body}\n\n[Warning: page ${pageNum} reached output length limit and may be incomplete.]`;
    }
    return body;
  }
  return pages
    .map((page) => {
      const pageNum = page.index + 1;
      const body = page.text || "(Empty page)";
      const warning =
        page.finishReason === "length"
          ? `\n\n[Warning: page ${pageNum} reached output length limit and may be incomplete.]`
          : "";
      return `## Page ${pageNum} / ${total}\n\n${body}${warning}`;
    })
    .join("\n\n");
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export function createOcrDocumentTool(
  deps: OcrDocumentDeps,
): TypeBoxAgentTool<typeof OcrDocumentParams, OcrDocumentDetails> {
  const { projectRoot, fsPort, policy } = deps;
  const doFetch = deps.fetch ?? fetch;
  const getApiKey = deps.getApiKey;
  const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS;

  return {
    name: OCR_DOCUMENT_TOOL_NAME,
    label: "OCR Document",
    description:
      "Extract text from PDF, Word (.doc/.docx), PowerPoint (.ppt/.pptx), or image files in the project using DeepSeek OCR API. Returns page-by-page recognized text (large documents are automatically spilled to a temp file for paginated reading with read_file).",
    parameters: OcrDocumentParams,
    async execute(_toolCallId, params, signal) {
      if (signal?.aborted) {
        throw new Error("OCR was aborted.");
      }
      const apiKey = getApiKey();
      if (!apiKey) {
        throw new Error("OCR is not available: DeepSeek API Key is not configured in settings.");
      }

      const purpose: OcrPurpose = params.purpose ?? "text_recognition";
      if (purpose !== "text_recognition" && purpose !== "rich_layout_recognition") {
        throw new Error('purpose must be "text_recognition" or "rich_layout_recognition".');
      }

      const rawPath = typeof params.path === "string" ? params.path.trim() : "";
      if (!rawPath) {
        throw new Error("path must not be empty.");
      }

      const rel = toProjectRelativePath(projectRoot, rawPath);
      policy.assertRead(rel);

      const ext = resolveOcrExtension(rel);
      if (!ext) {
        throw new Error(
          `Unsupported file extension for OCR: "${rel}". Supported formats: PDF, DOC, DOCX, PPT, PPTX, PNG, JPG, JPEG, WebP, GIF, BMP, TIFF.`,
        );
      }

      const stat = await fsPort.stat(rel);
      if (!stat || !stat.isFile) {
        throw new Error(`File not found: ${rel}`);
      }
      if (stat.size <= 0) {
        throw new Error(`File is empty: ${rel}`);
      }
      if (stat.size > MAX_OCR_FILE_BYTES) {
        throw new Error(
          `File "${rel}" (${formatMb(stat.size)}) exceeds the ${formatMb(MAX_OCR_FILE_BYTES)} OCR limit.`,
        );
      }

      const bytes = await fsPort.readBinaryFile(rel);
      if (bytes.byteLength <= 0 || bytes.byteLength > MAX_OCR_FILE_BYTES) {
        throw new Error(
          `File "${rel}" size is invalid (must be 1 byte to ${formatMb(MAX_OCR_FILE_BYTES)}).`,
        );
      }

      const mime = validateOcrFileMagic(ext, bytes);
      if (!mime) {
        throw new Error(
          `File "${rel}" does not match a valid ${ext.toUpperCase()} document or image signature.`,
        );
      }

      const formData = new FormData();
      formData.append("purpose", purpose);
      formData.append(
        "file",
        new Blob([toBlobPart(bytes)], { type: mime }),
        safeOcrUploadFilename(ext, mime),
      );

      const parsed = await postDeepSeekMultipart({
        path: "/ocr",
        apiKey,
        formData,
        fetch: doFetch,
        signal,
        timeoutMs,
        label: "OCR",
      });

      const { pages, pageCount, usage } = parseOcrResponse(parsed);
      const truncatedPages = pages
        .filter((page) => page.finishReason === "length")
        .map((page) => page.index + 1);

      const details: OcrDocumentDetails = {
        path: rel,
        purpose,
        pageCount,
        truncatedPages,
        ...(usage ? { usage } : {}),
      };

      return {
        content: [{ type: "text" as const, text: formatOcrResult(rel, pages, pageCount) }],
        details,
      };
    },
  };
}
