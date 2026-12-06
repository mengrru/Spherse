import { Type } from "@sinclair/typebox";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";
import { dirname, extname } from "../../../utils/paths.js";
import { checkJson } from "./json-check.js";
import { toProjectRelative, type FileWriteToolDeps } from "../../../services/access/file-tool-deps.js";

const WriteFileParams = Type.Object({
  path: Type.String({ description: "Path relative to project root" }),
  content: Type.String({ description: "Content to write to the file" }),
  createDirs: Type.Optional(Type.Boolean({ description: "Create parent directories if they don't exist", default: true })),
});

export function createWriteFileTool(deps: FileWriteToolDeps): TypeBoxAgentTool<typeof WriteFileParams> {
  const { projectRoot, fsPort, mutex, policy } = deps;
  const toRel = toProjectRelative(projectRoot);

  return {
    name: "write_file",
    label: "Write File",
    description:
      "Write content to a file in the project. Creates parent directories by default. " +
      "For .json files the content is validated and invalid JSON is rejected.",
    parameters: WriteFileParams,
    async execute(_toolCallId, params, _signal?: AbortSignal) {
      const rel = toRel(params.path);
      const createDirs = params.createDirs ?? true;

      try {
        policy.assertWrite(rel);
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: (err as Error).message }],
          details: { path: params.path, denied: true },
        };
      }

      return mutex.run(rel, async () => {
        if (extname(rel).toLowerCase() === ".json") {
          const check = checkJson(params.content);
          if (!check.ok) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: `Invalid JSON in ${params.path}: ${check.error}. Fix the JSON and try again.`,
                },
              ],
              details: { path: params.path, jsonError: true },
            };
          }
        }

        if (createDirs) {
          await fsPort.mkdirp(dirname(rel));
        }

        await fsPort.writeFile(rel, params.content);

        return {
          content: [{ type: "text" as const, text: `Successfully wrote ${params.content.length} bytes to ${params.path}` }],
          details: { path: params.path, size: params.content.length },
        };
      });
    },
  };
}
