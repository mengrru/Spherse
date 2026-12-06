import { Type } from "@sinclair/typebox";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";
import { dirname } from "../../../utils/paths.js";
import { toProjectRelative, type FileWriteToolDeps } from "../../../services/access/file-tool-deps.js";

const CopyFileParams = Type.Object({
  source: Type.String({ description: "Source file path relative to project root" }),
  destination: Type.String({ description: "Destination file path relative to project root" }),
});

export function createCopyFileTool(deps: FileWriteToolDeps): TypeBoxAgentTool<typeof CopyFileParams> {
  const { projectRoot, fsPort, mutex, policy } = deps;
  const toRel = toProjectRelative(projectRoot);

  return {
    name: "copy_file",
    label: "Copy File",
    description: "Copy a file within the project. Does not support directories. Fails if destination already exists.",
    parameters: CopyFileParams,
    async execute(_toolCallId, params, _signal) {
      const relSource = toRel(params.source);
      const relDest = toRel(params.destination);

      try {
        policy.assertRead(relSource);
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

      const sourceStat = await fsPort.stat(relSource);
      if (sourceStat === null) {
        return {
          content: [{ type: "text" as const, text: `Source not found: ${params.source}` }],
          details: { source: params.source, exists: false },
        };
      }

      if (sourceStat.isDirectory) {
        return {
          content: [{ type: "text" as const, text: `Source is a directory, copy_file only supports files: ${params.source}` }],
          details: { source: params.source, isDirectory: true },
        };
      }

      if ((await fsPort.stat(relDest)) !== null) {
        return {
          content: [{ type: "text" as const, text: `Destination already exists: ${params.destination}` }],
          details: { source: params.source, destination: params.destination, destinationExists: true },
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
        await fsPort.copyFile(relSource, relDest);

        return {
          content: [{ type: "text" as const, text: `Successfully copied ${params.source} to ${params.destination}` }],
          details: { source: params.source, destination: params.destination },
        };
      });
    },
  };
}
