import { Type } from "@sinclair/typebox";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";
import type { AccessPolicy } from "../../../services/access/access-policy.js";
import type { FsPort } from "../../../store/fs-port.js";
import { PROJECT_META_DIR } from "../../../types.js";
import { isBinaryBuffer } from "../../../utils/binary-detect.js";
import { shouldSkipDirEntry } from "../../../utils/fs-walk.js";
import { isProjectMetaPath } from "../../../utils/path-safety.js";
import { toProjectRelative, type FileToolDeps } from "../../../services/access/file-tool-deps.js";

const SearchContentParams = Type.Object({
  query: Type.String({ description: "Search query (substring match)" }),
  path: Type.Optional(Type.String({ description: "Directory path relative to project root. Defaults to project root." })),
  includePatterns: Type.Optional(Type.Array(Type.String(), { description: "File patterns to include, e.g. ['*.md', '*.txt']" })),
  include_meta: Type.Optional(Type.Boolean({
    description:
      "Whether to search inside the .spherse project-metadata directory. Default: false. .spherse stores agent definitions, session databases, skills, generated images, and project config. Keep the default unless you specifically need to inspect project metadata.",
    default: false,
  })),
});

const MAX_RESULTS = 100;

function matchesPattern(fileName: string, patterns: string[] | undefined): boolean {
  if (!patterns || patterns.length === 0) return true;
  return patterns.some((pattern) => {
    const regex = globToRegex(pattern);
    return regex.test(fileName);
  });
}

function globToRegex(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

function shouldSkipInSearch(name: string, includeMeta: boolean): boolean {
  if (name === PROJECT_META_DIR) return !includeMeta;
  return shouldSkipDirEntry(name);
}

interface SearchResult {
  file: string;
  line: number;
  text: string;
}

async function searchInFile(
  fsPort: FsPort,
  relPath: string,
  query: string,
  results: SearchResult[],
): Promise<void> {
  if (results.length >= MAX_RESULTS) return;

  let buf: Uint8Array;
  try {
    buf = await fsPort.readBinaryFile(relPath);
  } catch {
    return;
  }

  if (isBinaryBuffer(buf)) return;

  const content = new TextDecoder().decode(buf);
  const lines = content.split("\n");
  const lowerQuery = query.toLowerCase();

  for (let i = 0; i < lines.length && results.length < MAX_RESULTS; i++) {
    if (lines[i].toLowerCase().includes(lowerQuery)) {
      results.push({
        file: relPath,
        line: i + 1,
        text: lines[i].trimEnd(),
      });
    }
  }
}

async function searchDir(
  fsPort: FsPort,
  relDir: string,
  query: string,
  includePatterns: string[] | undefined,
  results: SearchResult[],
  policy: AccessPolicy,
  includeMeta: boolean,
): Promise<void> {
  if (results.length >= MAX_RESULTS) return;

  const entries = await fsPort.readdir(relDir === "" ? "." : relDir);

  for (const entry of entries) {
    if (results.length >= MAX_RESULTS) break;

    const entryRel = relDir === "" ? entry.name : `${relDir}/${entry.name}`;
    if (!policy.canRead(entryRel)) continue;

    if (entry.isDirectory) {
      if (shouldSkipInSearch(entry.name, includeMeta)) continue;
      await searchDir(fsPort, entryRel, query, includePatterns, results, policy, includeMeta);
    } else {
      if (!matchesPattern(entry.name, includePatterns)) continue;
      await searchInFile(fsPort, entryRel, query, results);
    }
  }
}

export function createSearchContentTool(deps: FileToolDeps): TypeBoxAgentTool<typeof SearchContentParams> {
  const { projectRoot, fsPort, policy } = deps;
  const toRel = toProjectRelative(projectRoot);

  return {
    name: "search_content",
    label: "Search Content",
    description: "Search file contents in the project for a query string. Returns matching file:line:text. Skips dotfiles, node_modules, and binary files. The .spherse metadata directory is excluded by default; set include_meta=true to search it.",
    parameters: SearchContentParams,
    async execute(_toolCallId, params, _signal) {
      const searchRel = params.path ? toRel(params.path) : "";
      const includeMeta = params.include_meta ?? false;

      if (searchRel !== "") {
        if (!includeMeta && isProjectMetaPath(searchRel)) {
          return {
            content: [{ type: "text" as const, text: `Set include_meta=true to search the ${PROJECT_META_DIR} directory.` }],
            details: { query: params.query, path: params.path, matches: 0, denied: true },
          };
        }

        try {
          policy.assertRead(searchRel);
        } catch (err) {
          return {
            content: [{ type: "text" as const, text: (err as Error).message }],
            details: { query: params.query, path: params.path, matches: 0, denied: true },
          };
        }
      }

      if ((await fsPort.stat(searchRel === "" ? "." : searchRel)) === null) {
        return {
          content: [{ type: "text" as const, text: `Path not found: ${params.path ?? "/"}` }],
          details: { query: params.query, path: params.path, matches: 0 },
        };
      }

      const results: SearchResult[] = [];
      await searchDir(fsPort, searchRel, params.query, params.includePatterns, results, policy, includeMeta);

      const text = results.length > 0
        ? results.map((r) => `${r.file}:${r.line}: ${r.text}`).join("\n")
        : `No matches found for "${params.query}"`;

      return {
        content: [{ type: "text" as const, text }],
        details: { query: params.query, matches: results.length, truncated: results.length >= MAX_RESULTS },
      };
    },
  };
}
