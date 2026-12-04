import os from "node:os";
import path from "node:path";
import { toProjectRelativePath } from "../utils/path-safety.js";

export type OsPathImpl = Pick<typeof path, "resolve" | "relative" | "isAbsolute">;

function platformPath(): OsPathImpl {
  return os.platform() === "win32" ? path.win32 : path.posix;
}

export function isPathInside(projectRoot: string, targetPath: string, impl: OsPathImpl = platformPath()): boolean {
  const root = impl.resolve(projectRoot);
  const target = impl.resolve(targetPath);
  const relative = impl.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !impl.isAbsolute(relative));
}

export function resolveOsPath(projectRoot: string, relativePath: string, impl: OsPathImpl = platformPath()): string {
  return impl.resolve(projectRoot, toProjectRelativePath(projectRoot, relativePath));
}
