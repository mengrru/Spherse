import { Type } from "@sinclair/typebox";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";
import { dirname } from "../../../utils/paths.js";
import { toProjectRelative, type FileWriteToolDeps } from "../../../services/access/file-tool-deps.js";

const MoveFileParams = Type.Object({
  source: Type.String({ description: "Source path relative to project root" }),
  destination: Type.String({ description: "Destination path relative to project root" }),
});

function isCrossDeviceError(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === "EXDEV";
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

      if ((await fsPort.stat(relSource)) === null) {
        return {
          content: [{ type: "text" as const, text: `Source not found: ${params.source}` }],
          details: { source: params.source, exists: false },
        };
      }

      if (relSource === "" || relDest === relSource || relDest.startsWith(`${relSource}/`)) {
        return {
          content: [{ type: "text" as const, text: `Cannot move into itself: ${params.source} → ${params.destination}` }],
          details: { source: params.source, destination: params.destination },
        };
      }

      return mutex.run(relDest, async () => {
        if ((await fsPort.stat(relDest)) !== null) {
          return {
            content: [{ type: "text" as const, text: `Destination already exists: ${params.destination}` }],
            details: { source: params.source, destination: params.destination, destinationExists: true },
          };
        }

        await fsPort.mkdirp(dirname(relDest));

        try {
          await fsPort.rename(relSource, relDest);
        } catch (err: unknown) {
          if (isCrossDeviceError(err)) {
            const sourceStat = await fsPort.stat(relSource);
            if (sourceStat !== null && sourceStat.isDirectory) {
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
