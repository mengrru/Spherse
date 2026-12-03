import type { AccessPolicy } from "../../../services/access/access-policy.js";
import type { FsPort } from "../../../store/fs-port.js";
import type { FileWriteMutex } from "../../../utils/file-write-mutex.js";
import { relative } from "../../../utils/paths.js";
import { resolveProjectPath } from "../../../utils/path-safety.js";

export interface FileToolDeps {
  readonly projectRoot: string;
  readonly fsPort: FsPort;
  readonly policy: AccessPolicy;
}

export interface FileWriteToolDeps extends FileToolDeps {
  readonly mutex: FileWriteMutex;
}

export function toProjectRelative(projectRoot: string): (relativePath: string) => string {
  const root = resolveProjectPath(projectRoot, ".");
  return (relativePath) => relative(root, resolveProjectPath(root, relativePath));
}
