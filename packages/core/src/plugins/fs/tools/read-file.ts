import { Type } from "@sinclair/typebox";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";
import { isBinaryBuffer } from "../../../utils/binary-detect.js";
import { bytesToBase64 } from "../../../utils/bytes.js";
import { sniffImageMime } from "../../../utils/image-mime.js";
import { extname } from "../../../utils/paths.js";
import { toProjectRelative, type FileToolDeps } from "../../../services/access/file-tool-deps.js";

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "svg", "ico", "webp"]);
const VISION_IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp"]);
const VISION_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_READ_IMAGE_BYTES = 5 * 1024 * 1024;
const OCR_HINT_EXTENSIONS = new Set([
  "pdf",
  "doc",
  "docx",
  "ppt",
  "pptx",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "bmp",
  "tif",
  "tiff",
]);
const DEFAULT_READ_MAX_LINES = 2_000;
const DEFAULT_READ_MAX_CHARS = 32_000;
const FOOTER_RESERVE_CHARS = 240;

function isImageExt(filePath: string): boolean {
  const ext = extname(filePath).slice(1).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}

function isVisionImageExt(filePath: string): boolean {
  const ext = extname(filePath).slice(1).toLowerCase();
  return VISION_IMAGE_EXTENSIONS.has(ext);
}

function isOcrHintExt(filePath: string): boolean {
  const ext = extname(filePath).slice(1).toLowerCase();
  return OCR_HINT_EXTENSIONS.has(ext);
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function splitFileLines(content: string): string[] {
  if (content.length === 0) return [];
  const normalized = content.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

function safeSliceHead(text: string, maxLen: number): string {
  if (maxLen <= 0) return "";
  if (maxLen >= text.length) return text;
  const code = text.charCodeAt(maxLen - 1);
  if (code >= 0xd800 && code <= 0xdbff) return text.slice(0, maxLen - 1);
  return text.slice(0, maxLen);
}

const ReadFileParams = Type.Object({
  path: Type.String({ description: "Path relative to project root" }),
  offset: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: "1-based starting line number for paginated reading (default: 1)",
    }),
  ),
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: `Maximum number of lines to return (default: ${DEFAULT_READ_MAX_LINES})`,
    }),
  ),
});

export function createReadFileTool(deps: FileToolDeps): TypeBoxAgentTool<typeof ReadFileParams> {
  const { projectRoot, fsPort, policy, supportsImageInput } = deps;
  const toRel = toProjectRelative(projectRoot);
  const utf8Decoder = new TextDecoder();

  return {
    name: "read_file",
    label: "Read File",
    description:
      "Read a text file or visually inspect an image file (PNG, JPEG, WebP up to 5 MB) in the project. For text files, supports optional 1-based line pagination via `offset` and `limit` (large files are automatically paginated with continuation hints). For supported images on vision-capable models, loads the image directly into context (`offset` and `limit` are ignored). Other binary files (PDFs, Office documents, fonts, databases, etc.) are refused with a hint — use `ocr_document` (if available) to extract text or `render_card` with `file_path` to display images.",
    parameters: ReadFileParams,
    async execute(_toolCallId, params, _signal) {
      const rel = toRel(params.path);
      try {
        policy.assertRead(rel);
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: (err as Error).message }],
          details: { path: params.path, denied: true },
        };
      }

      const visionExt = isVisionImageExt(rel);
      let stat: Awaited<ReturnType<typeof fsPort.stat>>;
      try {
        stat = await fsPort.stat(rel);
      } catch {
        return {
          content: [{ type: "text" as const, text: `Error: file not found at ${params.path}` }],
          details: undefined,
        };
      }
      if (!stat || !stat.isFile) {
        return {
          content: [{ type: "text" as const, text: `Error: file not found at ${params.path}` }],
          details: undefined,
        };
      }
      if (visionExt) {
        if (stat.size === 0) {
          return {
            content: [{ type: "text" as const, text: `Error: \`${params.path}\` is an empty image file (0 B).` }],
            details: { path: params.path, image: true, size: 0 },
          };
        }
        if (stat.size > MAX_READ_IMAGE_BYTES) {
          return {
            content: [
              {
                type: "text" as const,
                text: `Error: \`${params.path}\` is an image (${formatSize(stat.size)}) exceeding the ${formatSize(MAX_READ_IMAGE_BYTES)} limit for direct visual inspection. To display this image to the user, call \`render_card\` (if available) with \`file_path: "${params.path}"\`. If the \`ocr_document\` tool is available, you can use it to extract text from this image.`,
              },
            ],
            details: { path: params.path, binary: true, image: true, size: stat.size },
          };
        }
      }

      let buf: Uint8Array;
      try {
        buf = await fsPort.readBinaryFile(rel);
      } catch {
        return {
          content: [{ type: "text" as const, text: `Error: file not found at ${params.path}` }],
          details: undefined,
        };
      }

      const binary = isBinaryBuffer(buf);
      const sniffed = visionExt || binary ? sniffImageMime(buf) : null;
      if (sniffed && VISION_IMAGE_MIMES.has(sniffed)) {
        if (buf.byteLength > MAX_READ_IMAGE_BYTES) {
          return {
            content: [
              {
                type: "text" as const,
                text: `Error: \`${params.path}\` is an image (${formatSize(buf.byteLength)}) exceeding the ${formatSize(MAX_READ_IMAGE_BYTES)} limit for direct visual inspection. To display this image to the user, call \`render_card\` (if available) with \`file_path: "${params.path}"\`. If the \`ocr_document\` tool is available, you can use it to extract text from this image.`,
              },
            ],
            details: { path: params.path, binary: true, image: true, mimeType: sniffed, size: buf.byteLength },
          };
        }
        const canSeeImages = supportsImageInput ? supportsImageInput() : true;
        if (!canSeeImages) {
          return {
            content: [
              {
                type: "text" as const,
                text: `Cannot visually inspect \`${params.path}\` (${sniffed}, ${formatSize(buf.byteLength)}): the current model does not support image input. To display this image to the user, call \`render_card\` (if available) with \`file_path: "${params.path}"\`. If the \`ocr_document\` tool is available, you can use it to extract text from this image.`,
              },
            ],
            details: {
              path: params.path,
              binary: true,
              image: true,
              mimeType: sniffed,
              size: buf.byteLength,
              visionUnsupported: true,
            },
          };
        }
        return {
          content: [
            {
              type: "text" as const,
              text: `Loaded image \`${params.path}\` (${sniffed}, ${formatSize(buf.byteLength)}).`,
            },
            {
              type: "image" as const,
              data: bytesToBase64(buf),
              mimeType: sniffed,
            },
          ],
          details: {
            path: params.path,
            image: true,
            mimeType: sniffed,
            size: buf.byteLength,
          },
        };
      }

      if (visionExt) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: \`${params.path}\` has an image extension but is not a valid PNG, JPEG, or WebP image.`,
            },
          ],
          details: { path: params.path, binary, image: true, size: buf.byteLength },
        };
      }

      if (binary) {
        const size = buf.length;
        const image = isImageExt(rel);
        const ocrHint = isOcrHintExt(rel)
          ? " If the `ocr_document` tool is available, you can use it to extract text from this file."
          : "";
        const hint = image
          ? `Error: \`${params.path}\` is a binary image file (${formatSize(size)}). Direct visual inspection supports PNG, JPEG, and WebP. To display this image, call \`render_card\` (if available) with \`file_path: "${params.path}"\`.${ocrHint}`
          : `Error: \`${params.path}\` is a binary file (${formatSize(size)}). \`read_file\` only returns text and cannot read binary content.${ocrHint}`;
        return {
          content: [{ type: "text" as const, text: hint }],
          details: { path: params.path, binary: true, image, size },
        };
      }

      const content = utf8Decoder.decode(buf);
      const hasPaginationParams = params.offset !== undefined || params.limit !== undefined;
      const lines = splitFileLines(content);
      const totalLines = lines.length;

      if (
        !hasPaginationParams &&
        totalLines <= DEFAULT_READ_MAX_LINES &&
        content.length <= DEFAULT_READ_MAX_CHARS
      ) {
        return {
          content: [{ type: "text" as const, text: content }],
          details: { path: params.path, size: content.length },
        };
      }

      const startLine = Math.max(1, Math.floor(params.offset ?? 1));
      const requestedLimit = Math.max(1, Math.floor(params.limit ?? DEFAULT_READ_MAX_LINES));

      if (totalLines === 0 || startLine > totalLines) {
        const msg =
          totalLines === 0
            ? `[File \`${params.path}\` is empty (0 lines).]`
            : `[File \`${params.path}\` has ${totalLines} line(s); requested offset ${startLine} is past end of file.]`;
        return {
          content: [{ type: "text" as const, text: msg }],
          details: {
            path: params.path,
            size: content.length,
            totalLines,
            offset: startLine,
            returnedLines: 0,
            truncated: false,
          },
        };
      }

      const charBudget = Math.max(1_000, DEFAULT_READ_MAX_CHARS - FOOTER_RESERVE_CHARS);
      const maxEndIdx = Math.min(totalLines, startLine - 1 + requestedLimit);
      const selected: string[] = [];
      let usedChars = 0;
      let lineTruncated = false;

      for (let i = startLine - 1; i < maxEndIdx; i++) {
        const line = lines[i];
        const nextLen = usedChars + (selected.length > 0 ? 1 : 0) + line.length;
        if (nextLen > charBudget) {
          if (selected.length === 0) {
            selected.push(safeSliceHead(line, charBudget));
            lineTruncated = true;
          }
          break;
        }
        selected.push(line);
        usedChars = nextLen;
      }

      const endLine = startLine + selected.length - 1;
      const hasMoreLines = endLine < totalLines;
      const truncated = hasMoreLines || lineTruncated;
      const body = selected.join("\n");

      let footer: string;
      if (lineTruncated && !hasMoreLines) {
        footer = `\n\n[Showing truncated line ${startLine} of ${totalLines} (${formatSize(buf.length)}): single line exceeded ${charBudget} chars.]`;
      } else if (hasMoreLines) {
        const lineNote = lineTruncated ? " (line truncated to fit page budget)" : "";
        footer = `\n\n[Showing lines ${startLine}-${endLine} of ${totalLines} (${formatSize(buf.length)})${lineNote}. Use read_file with offset=${endLine + 1}, limit=${requestedLimit} to read more.]`;
      } else {
        footer = `\n\n[Showing lines ${startLine}-${endLine} of ${totalLines} (${formatSize(buf.length)}). End of file.]`;
      }

      return {
        content: [{ type: "text" as const, text: `${body}${footer}` }],
        details: {
          path: params.path,
          size: content.length,
          totalLines,
          startLine,
          endLine,
          truncated,
        },
      };
    },
  };
}
