import { nanoid } from "nanoid";
import { isMissingFileError, type FsPort } from "./fs-port.js";
import { toProjectRelativePath } from "../utils/path-safety.js";

export const TOOL_OUTPUTS_DIR = ".spherse/tmp/tool-outputs";
export const STALE_TOOL_OUTPUT_TTL_MS = 24 * 60 * 60 * 1000;

const SAFE_SEGMENT_RE = /^[a-zA-Z0-9_-]{1,64}$/;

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

export async function writeSpilledToolOutput(
  fsPort: FsPort,
  projectRoot: string,
  sessionId: string,
  toolCallId: string,
  content: string,
): Promise<string> {
  const sessionDir = sanitizeSessionDirSegment(sessionId);
  const fileName = `${sanitizeToolFileSegment(toolCallId)}.txt`;
  const relDir = toProjectRelativePath(projectRoot, `${TOOL_OUTPUTS_DIR}/${sessionDir}`);
  const relFile = toProjectRelativePath(projectRoot, `${relDir}/${fileName}`);
  await fsPort.mkdirp(relDir);
  await fsPort.writeFile(relFile, content);
  return relFile;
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
