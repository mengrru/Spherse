import type { AccessPolicy } from "./access-policy.js";
import type { FsPort } from "../../store/fs-port.js";
import type { FileWriteMutex } from "../../utils/file-write-mutex.js";
import { toProjectRelativePath } from "../../utils/path-safety.js";

export interface FileToolDeps {
  readonly projectRoot: string;
  readonly fsPort: FsPort;
  readonly policy: AccessPolicy;
  readonly supportsImageInput?: () => boolean;
}

export interface FileWriteToolDeps extends FileToolDeps {
  readonly mutex: FileWriteMutex;
}

export function toProjectRelative(projectRoot: string): (inputPath: string) => string {
  return (inputPath) => toProjectRelativePath(projectRoot, inputPath);
}
