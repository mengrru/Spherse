import { isPathInside, type OsPathImpl } from "@spherse/core/node";

export function isInsideAnyOpenProject(
  absoluteFilePath: string,
  projectRoots: string[],
  impl?: OsPathImpl,
): boolean {
  return projectRoots.some((root) => isPathInside(root, absoluteFilePath, impl));
}
