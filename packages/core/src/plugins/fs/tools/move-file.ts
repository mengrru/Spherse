import { Type } from "@sinclair/typebox";
import { AccessDeniedError } from "../../../errors.js";
import type { AccessPolicy } from "../../../services/access/access-policy.js";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";
import type { FsPort } from "../../../store/fs-port.js";
import { dirname } from "../../../utils/paths.js";
import { normalizePolicyPath } from "../../../utils/path-safety.js";
import { toProjectRelative, type FileWriteToolDeps } from "../../../services/access/file-tool-deps.js";

const MoveFileParams = Type.Object({
  source: Type.String({ description: "Source path relative to project root" }),
  destination: Type.String({ description: "Destination path relative to project root" }),
});

function isCrossDeviceError(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === "EXDEV";
}

async function assertDirectoryTreeMovable(
  fsPort: FsPort,
  sourceDir: string,
  destDir: string,
  policy: AccessPolicy,
): Promise<void> {
  const entries = await fsPort.readdir(sourceDir);
  for (const entry of entries) {
    const childSource = `${sourceDir}/${entry.name}`;
    const childDest = `${destDir}/${entry.name}`;
    policy.assertMoveSource(childSource);
    policy.assertTransferDest(childDest);
    if (entry.isDirectory) {
      await assertDirectoryTreeMovable(fsPort, childSource, childDest, policy);
    }
  }
}

export function createMoveFileTool(deps: FileWriteToolDeps): TypeBoxAgentTool<typeof MoveFileParams> {
  const { projectRoot, fsPort, mutex, policy } = deps;
  const toRel = toProjectRelative(projectRoot);

  return {
    name: "move_file",
    label: "Move File",
    description: "Move or rename a file or directory within the project. Fails if destination already exists.",
    parameters: MoveFileParams,
    async execute(_toolCallId, params, _signal) {
      const relSource = toRel(params.source);
      const relDest = toRel(params.destination);

      try {
        policy.assertMoveSource(relSource);
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: (err as Error).message }],
          details: { source: params.source, denied: true },
        };
      }

      try {
        policy.assertTransferDest(relDest);
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: (err as Error).message }],
          details: { source: params.source, destination: params.destination, denied: true },
        };
      }

      const normSource = normalizePolicyPath(relSource).toLowerCase();
      const normDest = normalizePolicyPath(relDest).toLowerCase();
      if (relSource === "" || normDest === normSource || normDest.startsWith(`${normSource}/`)) {
        return {
          content: [{ type: "text" as const, text: `Cannot move into itself: ${params.source} → ${params.destination}` }],
          details: { source: params.source, destination: params.destination },
        };
      }

      const runLocked = async <T>(fn: () => Promise<T>): Promise<T> => {
        if (relSource === relDest) return mutex.run(relDest, fn);
        const [first, second] = relSource < relDest ? [relSource, relDest] : [relDest, relSource];
        return mutex.run(first, () => mutex.run(second, fn));
      };

      return runLocked(async () => {
        const sourceStat = await fsPort.stat(relSource);
        if (sourceStat === null) {
          return {
            content: [{ type: "text" as const, text: `Source not found: ${params.source}` }],
            details: { source: params.source, exists: false },
          };
        }

        if ((await fsPort.stat(relDest)) !== null) {
          return {
            content: [{ type: "text" as const, text: `Destination already exists: ${params.destination}` }],
            details: { source: params.source, destination: params.destination, destinationExists: true },
          };
        }

        if (sourceStat.isDirectory) {
          try {
            await assertDirectoryTreeMovable(fsPort, relSource, relDest, policy);
          } catch (err) {
            if (err instanceof AccessDeniedError) {
              return {
                content: [{ type: "text" as const, text: err.message }],
                details: { source: params.source, destination: params.destination, denied: true },
              };
            }
            throw err;
          }
        }

        await fsPort.mkdirp(dirname(relDest));

        try {
          await fsPort.rename(relSource, relDest);
        } catch (err: unknown) {
          if (isCrossDeviceError(err)) {
            if (sourceStat.isDirectory) {
              await fsPort.copyTree(relSource, relDest);
              await fsPort.rm(relSource, { recursive: true });
            } else {
              await fsPort.copyFile(relSource, relDest);
              await fsPort.unlink(relSource);
            }
          } else {
            throw err;
          }
        }

        return {
          content: [{ type: "text" as const, text: `Successfully moved ${params.source} to ${params.destination}` }],
          details: { source: params.source, destination: params.destination },
        };
      });
    },
  };
}
