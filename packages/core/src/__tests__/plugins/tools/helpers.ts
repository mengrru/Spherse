import { llmAccessPolicy, type AccessPolicy } from "../../../services/access/access-policy.js";
import { NodeFsPort } from "../../../node/node-fs-port.js";
import { FileWriteMutex } from "../../../utils/file-write-mutex.js";
import type { FileToolDeps, FileWriteToolDeps } from "../../../services/access/file-tool-deps.js";

export const permissivePolicy = (projectRoot: string): AccessPolicy => llmAccessPolicy(projectRoot, []);

export function readDeps(projectRoot: string, policy: AccessPolicy = permissivePolicy(projectRoot)): FileToolDeps {
  return { projectRoot, fsPort: new NodeFsPort(projectRoot), policy };
}

export function writeDeps(
  projectRoot: string,
  policy?: AccessPolicy,
  mutex: FileWriteMutex = new FileWriteMutex(),
): FileWriteToolDeps {
  return { ...readDeps(projectRoot, policy), mutex };
}
