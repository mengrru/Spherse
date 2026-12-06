import { Type } from "@sinclair/typebox";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";
import { extname } from "../../../utils/paths.js";
import { checkJson } from "./json-check.js";
import { toProjectRelative, type FileWriteToolDeps } from "../../../services/access/file-tool-deps.js";

const EditFileParams = Type.Object({
  path: Type.String({ description: "Path relative to project root" }),
  old_string: Type.String({ description: "The exact text to find and replace in the file" }),
  new_string: Type.String({ description: "The text to replace old_string with. Use empty string to delete." }),
  replace_all: Type.Optional(Type.Boolean({ description: "Replace all occurrences of old_string. Default false.", default: false })),
});

export function createEditFileTool(deps: FileWriteToolDeps): TypeBoxAgentTool<typeof EditFileParams> {
  const { projectRoot, fsPort, mutex, policy } = deps;
  const toRel = toProjectRelative(projectRoot);

  return {
    name: "edit_file",
    label: "Edit File",
    description:
      "Edit a file by replacing exact text matches. Provide old_string (must appear in the file) and new_string (replacement text). " +
      "Fails if old_string is not found or matches multiple times unless replace_all is true. " +
      "For .json files the resulting content is validated and invalid JSON is rejected.",
    parameters: EditFileParams,
    async execute(_toolCallId, params, _signal) {
      const rel = toRel(params.path);
      try {
        policy.assertRead(rel);
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: (err as Error).message }],
          details: { path: params.path, denied: true },
        };
      }

      try {
        policy.assertWrite(rel);
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: (err as Error).message }],
          details: { path: params.path, denied: true },
        };
      }

      const replaceAll = params.replace_all ?? false;

      return mutex.run(rel, async () => {
        let content: string;
        try {
          content = await fsPort.readFile(rel);
        } catch {
          return {
            content: [{ type: "text" as const, text: `Error: file not found at ${params.path}` }],
            details: undefined,
          };
        }

        const matchCount = content.split(params.old_string).length - 1;

        if (matchCount === 0) {
          return {
            content: [
              {
                type: "text" as const,
                text: `Error: old_string not found in ${params.path}. Make sure the text matches exactly, including whitespace and indentation.`,
              },
            ],
            details: undefined,
          };
        }

        if (matchCount > 1 && !replaceAll) {
          return {
            content: [
              {
                type: "text" as const,
                text: `Error: old_string matches ${matchCount} locations in ${params.path}. Provide more surrounding context to make it unique, or set replace_all to true.`,
              },
            ],
            details: undefined,
          };
        }

        const newContent = replaceAll
          ? content.replaceAll(params.old_string, params.new_string)
          : content.replace(params.old_string, params.new_string);

        if (extname(rel).toLowerCase() === ".json") {
          const check = checkJson(newContent);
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

        await fsPort.writeFile(rel, newContent);

        return {
          content: [
            {
              type: "text" as const,
              text: `Successfully edited ${params.path}: replaced ${replaceAll ? matchCount : 1} occurrence(s)`,
            },
          ],
          details: { path: params.path, replacements: replaceAll ? matchCount : 1 },
        };
      });
    },
  };
}
