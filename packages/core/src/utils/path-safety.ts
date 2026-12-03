import { isAbsolute, relative, resolve } from "./paths.js";
import { AccessDeniedError } from "../errors.js";
import { PROJECT_META_DIR } from "../types.js";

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

export function resolveProjectPath(
  projectRoot: string,
  relativePath: string,
): string {
  const root = resolveAbsolute(projectRoot);
  const resolved = resolveAbsolute(resolve(root, relativePath));
  return assertInsideProject(root, resolved, relativePath);
}

export function isProjectMetaPath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/");
  return normalized === PROJECT_META_DIR || normalized.startsWith(`${PROJECT_META_DIR}/`);
}
