import { nanoid } from "nanoid";
import type { AgentToolResult, AfterToolCallResult } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { isMissingFileError, type FsPort } from "../../store/fs-port.js";
import { toProjectRelativePath } from "../../utils/path-safety.js";

export const DEFAULT_MAX_TOOL_OUTPUT_CHARS = 32_000;
export const TOOL_OUTPUTS_DIR = ".spherse/tmp/tool-outputs";
export const STALE_TOOL_OUTPUT_TTL_MS = 24 * 60 * 60 * 1000;

const HEAD_RATIO = 0.3;
const SAFE_SEGMENT_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export interface TruncatedToolOutput {
  readonly text: string;
  readonly truncated: boolean;
  readonly totalChars: number;
  readonly totalLines: number;
  readonly headLines: number;
  readonly tailLines: number;
}

export interface GuardToolResultInput {
  readonly toolName: string;
  readonly toolCallId: string;
  readonly result: AgentToolResult<unknown>;
  readonly sessionId: string;
  readonly projectRoot: string;
  readonly fsPort: FsPort;
  readonly maxChars?: number;
  readonly log?: { warn(message: string, ...args: unknown[]): void };
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function sanitizeSessionDirSegment(sessionId: string): string {
  if (SAFE_SEGMENT_RE.test(sessionId)) return sessionId;
  const cleaned = sessionId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 32) || "session";
  return `${cleaned}-${fnv1aHex(sessionId)}`;
}

function sanitizeToolFileSegment(toolCallId: string): string {
  if (SAFE_SEGMENT_RE.test(toolCallId)) return toolCallId;
  const cleaned = toolCallId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40) || "call";
  return `${cleaned}-${nanoid(8)}`;
}

function safeSliceHead(text: string, maxLen: number): string {
  if (maxLen <= 0) return "";
  if (maxLen >= text.length) return text;
  const code = text.charCodeAt(maxLen - 1);
  if (code >= 0xd800 && code <= 0xdbff) {
    return text.slice(0, maxLen - 1);
  }
  return text.slice(0, maxLen);
}

function safeSliceTail(text: string, maxLen: number): string {
  if (maxLen <= 0) return "";
  if (maxLen >= text.length) return text;
  const start = text.length - maxLen;
  const code = text.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff) {
    return text.slice(start + 1);
  }
  return text.slice(start);
}

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const raw = text.split("\n");
  if (raw.length > 1 && raw[raw.length - 1] === "") {
    raw.pop();
  }
  return raw;
}

function buildOmissionBanner(params: {
  readonly totalChars: number;
  readonly totalLines: number;
  readonly maxChars: number;
  readonly headLines: number;
  readonly tailLines: number;
  readonly spillPath?: string;
}): string {
  const { totalChars, totalLines, maxChars, headLines, tailLines, spillPath } = params;
  const base = `Output truncated: ${totalChars} chars (${totalLines} lines) exceeded ${maxChars} char limit. Showing first ${headLines} and last ${tailLines} lines.`;
  const hint = spillPath
    ? ` Full output saved to \`${spillPath}\` — use \`read_file\` with \`offset\` and \`limit\` to inspect omitted lines.`
    : "";
  return `\n\n... [${base}${hint}] ...\n\n`;
}

export function truncateToolOutputText(
  text: string,
  maxChars = DEFAULT_MAX_TOOL_OUTPUT_CHARS,
  options?: { readonly spillPath?: string },
): TruncatedToolOutput {
  const lines = splitLines(text);
  const totalLines = lines.length;
  const totalChars = text.length;

  if (totalChars <= maxChars) {
    return {
      text,
      truncated: false,
      totalChars,
      totalLines,
      headLines: totalLines,
      tailLines: 0,
    };
  }

  const probeBanner = buildOmissionBanner({
    totalChars,
    totalLines,
    maxChars,
    headLines: totalLines,
    tailLines: totalLines,
    spillPath: options?.spillPath,
  });

  if (maxChars <= probeBanner.length + 16) {
    const marker = "\n...[truncated]...\n";
    if (maxChars <= marker.length) {
      return {
        text: safeSliceHead(text, maxChars),
        truncated: true,
        totalChars,
        totalLines,
        headLines: totalLines > 0 ? 1 : 0,
        tailLines: 0,
      };
    }
    const budget = maxChars - marker.length;
    const headBudget = Math.floor(budget * HEAD_RATIO);
    const tailBudget = budget - headBudget;
    return {
      text: `${safeSliceHead(text, headBudget)}${marker}${safeSliceTail(text, tailBudget)}`,
      truncated: true,
      totalChars,
      totalLines,
      headLines: 1,
      tailLines: tailBudget > 0 ? 1 : 0,
    };
  }

  const contentBudget = maxChars - probeBanner.length;
  const headBudget = Math.floor(contentBudget * HEAD_RATIO);
  const tailBudget = contentBudget - headBudget;

  let headText = "";
  let tailText = "";
  let headCount = 0;
  let tailCount = 0;

  if (lines.length <= 1) {
    headText = safeSliceHead(text, headBudget);
    tailText = safeSliceTail(text, tailBudget);
    headCount = headText.length > 0 ? 1 : 0;
    tailCount = tailText.length > 0 ? 1 : 0;
  } else {
    const headParts: string[] = [];
    let headLen = 0;
    for (let i = 0; i < lines.length; i++) {
      const nextLen = headLen + (headParts.length > 0 ? 1 : 0) + lines[i].length;
      if (nextLen > headBudget) break;
      headParts.push(lines[i]);
      headLen = nextLen;
    }
    if (headParts.length === 0 && headBudget > 0) {
      headText = safeSliceHead(lines[0], headBudget);
      headCount = 1;
    } else {
      headText = headParts.join("\n");
      headCount = headParts.length;
    }

    const tailParts: string[] = [];
    let tailLen = 0;
    const minTailIdx = headCount;
    for (let i = lines.length - 1; i >= minTailIdx; i--) {
      const nextLen = tailLen + (tailParts.length > 0 ? 1 : 0) + lines[i].length;
      if (nextLen > tailBudget) break;
      tailParts.push(lines[i]);
      tailLen = nextLen;
    }
    if (tailParts.length === 0 && tailBudget > 0) {
      tailText = safeSliceTail(lines[lines.length - 1], tailBudget);
      tailCount = 1;
    } else {
      tailParts.reverse();
      tailText = tailParts.join("\n");
      tailCount = tailParts.length;
    }
  }

  const banner = buildOmissionBanner({
    totalChars,
    totalLines,
    maxChars,
    headLines: headCount,
    tailLines: tailCount,
    spillPath: options?.spillPath,
  });

  let combined = `${headText}${banner}${tailText}`;
  if (combined.length > maxChars) {
    const allowed = Math.max(0, maxChars - banner.length);
    const trimmedHead = safeSliceHead(headText, Math.floor(allowed * HEAD_RATIO));
    const trimmedTail = safeSliceTail(tailText, allowed - trimmedHead.length);
    combined = `${trimmedHead}${banner}${trimmedTail}`;
  }

  return {
    text: combined,
    truncated: true,
    totalChars,
    totalLines,
    headLines: headCount,
    tailLines: tailCount,
  };
}

export async function guardToolResult(
  input: GuardToolResultInput,
): Promise<AfterToolCallResult | undefined> {
  try {
    const maxChars = input.maxChars ?? DEFAULT_MAX_TOOL_OUTPUT_CHARS;
    const content = input.result.content;
    if (!Array.isArray(content) || content.length === 0) return undefined;

    let totalTextChars = 0;
    const textParts: string[] = [];
    let firstTextIdx = -1;
    for (let i = 0; i < content.length; i++) {
      const block = content[i];
      if (block.type === "text" && typeof block.text === "string") {
        if (firstTextIdx === -1) firstTextIdx = i;
        totalTextChars += block.text.length;
        textParts.push(block.text);
      }
    }
    if (firstTextIdx === -1) return undefined;
    const joinOverhead = Math.max(0, textParts.length - 1);
    if (totalTextChars + joinOverhead <= maxChars) return undefined;

    const fullText = textParts.join("\n");
    let spillPath: string | undefined;

    if (input.toolName !== "read_file") {
      try {
        const sessionDir = sanitizeSessionDirSegment(input.sessionId);
        const fileName = `${sanitizeToolFileSegment(input.toolCallId)}.txt`;
        const relDir = toProjectRelativePath(input.projectRoot, `${TOOL_OUTPUTS_DIR}/${sessionDir}`);
        const relFile = toProjectRelativePath(input.projectRoot, `${relDir}/${fileName}`);
        await input.fsPort.mkdirp(relDir);
        await input.fsPort.writeFile(relFile, fullText);
        spillPath = relFile;
      } catch (err) {
        input.log?.warn(
          "failed to spill oversized tool output for %s (%s), falling back to inline truncation: %o",
          input.toolName,
          input.toolCallId,
          err,
        );
      }
    }

    const truncated = truncateToolOutputText(fullText, maxChars, { spillPath });
    const nextContent: (TextContent | ImageContent)[] = [];
    let inserted = false;
    for (const block of content) {
      if (block.type === "text") {
        if (!inserted) {
          nextContent.push({ type: "text", text: truncated.text });
          inserted = true;
        }
      } else {
        nextContent.push(block);
      }
    }
    return { content: nextContent };
  } catch (err) {
    input.log?.warn("tool output guard failed unexpectedly for %s: %o", input.toolName, err);
    return undefined;
  }
}

export async function cleanupSessionToolOutputs(
  fsPort: FsPort,
  projectRoot: string,
  sessionId: string,
  log?: { warn(message: string, ...args: unknown[]): void },
): Promise<void> {
  try {
    const relDir = toProjectRelativePath(
      projectRoot,
      `${TOOL_OUTPUTS_DIR}/${sanitizeSessionDirSegment(sessionId)}`,
    );
    await fsPort.rm(relDir, { recursive: true });
  } catch (err) {
    if (isMissingFileError(err)) return;
    log?.warn("failed to clean up tool outputs for session %s: %o", sessionId, err);
  }
}

export async function pruneStaleToolOutputs(
  fsPort: FsPort,
  projectRoot: string,
  options?: {
    readonly maxAgeMs?: number;
    readonly now?: number;
    readonly isCancelled?: () => boolean;
    readonly log?: { warn(message: string, ...args: unknown[]): void };
  },
): Promise<void> {
  const maxAgeMs = options?.maxAgeMs ?? STALE_TOOL_OUTPUT_TTL_MS;
  const now = options?.now ?? Date.now();
  const isCancelled = options?.isCancelled;
  const log = options?.log;

  try {
    const rootRel = toProjectRelativePath(projectRoot, TOOL_OUTPUTS_DIR);
    let sessionDirs;
    try {
      sessionDirs = await fsPort.readdir(rootRel);
    } catch (err) {
      if (isMissingFileError(err)) return;
      throw err;
    }

    for (const entry of sessionDirs) {
      if (isCancelled?.()) return;
      if (!entry.isDirectory) continue;
      const dirRel = toProjectRelativePath(projectRoot, `${rootRel}/${entry.name}`);
      let files;
      try {
        files = await fsPort.readdir(dirRel);
      } catch (err) {
        if (isCancelled?.() || isMissingFileError(err)) continue;
        log?.warn("failed to scan tool output dir %s: %o", dirRel, err);
        continue;
      }

      let remaining = 0;
      for (const file of files) {
        if (isCancelled?.()) return;
        const fileRel = toProjectRelativePath(projectRoot, `${dirRel}/${file.name}`);
        if (file.isDirectory) {
          remaining += 1;
          continue;
        }
        try {
          const stat = await fsPort.stat(fileRel);
          if (stat && stat.isFile && stat.mtime > 0 && now - stat.mtime > maxAgeMs) {
            await fsPort.unlink(fileRel);
          } else {
            remaining += 1;
          }
        } catch (err) {
          if (isCancelled?.()) return;
          if (!isMissingFileError(err)) {
            remaining += 1;
            log?.warn("failed to prune tool output file %s: %o", fileRel, err);
          }
        }
      }

      if (remaining === 0 && !isCancelled?.()) {
        try {
          await fsPort.rm(dirRel, { recursive: true });
        } catch (err) {
          if (isCancelled?.()) return;
          if (!isMissingFileError(err)) {
            log?.warn("failed to remove empty tool output dir %s: %o", dirRel, err);
          }
        }
      }
    }
  } catch (err) {
    if (isCancelled?.() || isMissingFileError(err)) return;
    log?.warn("failed to prune stale tool outputs: %o", err);
  }
}
