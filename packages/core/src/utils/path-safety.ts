import { isAbsolute, normalize, relative, resolve } from "./paths.js";
import { AccessDeniedError } from "../errors.js";
import { PROJECT_META_DIR } from "../types.js";

const DRIVE_ABSOLUTE_RE = /^[a-zA-Z]:\//;

function resolveAbsolute(path: string): string {
  const resolved = resolve(path);
  return resolved.length > 1 && resolved.endsWith("/") ? resolved.slice(0, -1) : resolved;
}

export function isPathInside(projectRoot: string, targetPath: string): boolean {
  const root = resolveAbsolute(projectRoot);
  const target = resolveAbsolute(targetPath);
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function assertInsideProject(
  projectRoot: string,
  targetPath: string,
  inputPath: string,
): string {
  const resolved = resolveAbsolute(targetPath);
  if (!isPathInside(projectRoot, resolved)) {
    throw new AccessDeniedError(`Path traversal denied: ${inputPath}`);
  }
  return resolved;
}

function canonicalUnderRoot(root: string, inputPath: string): string {
  const resolved = resolveAbsolute(resolve(root, inputPath.replace(/\\/g, "/")));
  const rel = relative(root, assertInsideProject(root, resolved, inputPath));
  if (DRIVE_ABSOLUTE_RE.test(rel)) {
    throw new AccessDeniedError(`Path traversal denied: ${inputPath}`);
  }
  return rel;
}

export function toProjectRelativePath(projectRoot: string, inputPath: string): string {
  return canonicalUnderRoot(resolveAbsolute(projectRoot), inputPath);
}

export function resolveProjectPath(
  projectRoot: string,
  relativePath: string,
): string {
  const root = resolveAbsolute(projectRoot);
  return resolveAbsolute(resolve(root, canonicalUnderRoot(root, relativePath)));
}

export function normalizePolicySegment(segment: string): string {
  const colonIdx = segment.indexOf(":");
  const withoutStream = colonIdx === -1 ? segment : segment.slice(0, colonIdx);
  const stripped = withoutStream.replace(/[. ]+$/, "");
  return stripped.length > 0 ? stripped : segment;
}

export function normalizePolicyPath(relativePath: string): string {
  const slashNormalized = relativePath.replace(/\\/g, "/");
  if (!slashNormalized || slashNormalized === ".") return "";
  const normalized = normalize(slashNormalized).replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (!normalized || normalized === ".") return "";
  return normalized
    .split("/")
    .map((segment) => normalizePolicySegment(segment))
    .join("/");
}

export function isProjectMetaPath(relativePath: string): boolean {
  const normalized = normalizePolicyPath(relativePath).toLowerCase();
  return normalized === PROJECT_META_DIR || normalized.startsWith(`${PROJECT_META_DIR}/`);
}
