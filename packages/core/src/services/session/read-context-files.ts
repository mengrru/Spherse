import type { AccessPolicy } from "../access/access-policy.js";
import type { FsPort } from "../../store/fs-port.js";
import { relative, resolve } from "../../utils/paths.js";
import { resolveProjectPath } from "../../utils/path-safety.js";

export interface ContextFile {
  path: string;
  content: string;
}

export async function readContextFiles(
  projectRoot: string,
  fsPort: FsPort,
  contextPaths: string[] | undefined,
  getAccessPolicy?: () => AccessPolicy,
): Promise<ContextFile[]> {
  if (!contextPaths || contextPaths.length === 0) return [];

  const root = resolve(projectRoot);
  const files: ContextFile[] = [];

  for (const relPath of contextPaths) {
    let resolved: string;
    try {
      resolved = resolveProjectPath(projectRoot, relPath);
    } catch {
      continue;
    }
    if (getAccessPolicy && !getAccessPolicy().canRead(relPath)) {
      continue;
    }

    try {
      const content = await fsPort.readFile(relative(root, resolved));
      files.push({ path: relPath, content });
    } catch {
      continue;
    }
  }

  return files;
}
