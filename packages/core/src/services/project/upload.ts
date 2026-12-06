import { AccessDeniedError, ValidationError } from "../../errors.js";
import { PROJECT_META_DIR } from "../../types.js";
import { basename } from "../../utils/paths.js";

const INVALID_UPLOAD_NAME_RE = /[/\\:]/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) < 0x20) return true;
  }
  return false;
}

export interface UploadFileResult {
  path: string;
  bytes: number;
  renamed: boolean;
}

export function assertUploadTargetPath(relDir: string): void {
  if (!relDir) return;
  const firstSegment = relDir.split("/")[0];
  if (firstSegment.toLowerCase() === PROJECT_META_DIR) {
    throw new AccessDeniedError(`Access denied: upload to "${relDir}" is not permitted`);
  }
}

export function sanitizeUploadFilename(filename: string): string {
  const safeName = basename(filename.trim()).trim();
  if (
    !safeName ||
    safeName === "." ||
    safeName === ".." ||
    INVALID_UPLOAD_NAME_RE.test(safeName) ||
    hasControlChar(safeName)
  ) {
    throw new ValidationError("Invalid file name");
  }
  return safeName;
}

export function dedupeFileName(existing: ReadonlySet<string>, filename: string): string {
  const taken = new Set<string>();
  for (const name of existing) taken.add(name.toLowerCase());
  if (!taken.has(filename.toLowerCase())) return filename;
  const dot = filename.lastIndexOf(".");
  const base = dot > 0 ? filename.slice(0, dot) : filename;
  const ext = dot > 0 ? filename.slice(dot) : "";
  for (let i = 1; ; i++) {
    const candidate = `${base} (${i})${ext}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}
